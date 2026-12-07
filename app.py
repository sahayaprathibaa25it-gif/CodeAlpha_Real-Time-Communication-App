
import os
from flask import (
    Flask, render_template, request, redirect,
    url_for, flash, send_from_directory
)
from flask_sqlalchemy import SQLAlchemy
from flask_login import (
    LoginManager, UserMixin, login_user,
    login_required, logout_user, current_user
)
from flask_socketio import SocketIO, join_room, leave_room, emit
from werkzeug.security import generate_password_hash, check_password_hash
from werkzeug.utils import secure_filename

app = Flask(__name__)

app.config["SECRET_KEY"] = os.environ.get(
    "SECRET_KEY", "change-this-secret-before-deployment"
)
app.config["SQLALCHEMY_DATABASE_URI"] = "sqlite:///meeting.db"
app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False
app.config["MAX_CONTENT_LENGTH"] = 20 * 1024 * 1024

UPLOAD_FOLDER = os.path.join(app.root_path, "uploads")
os.makedirs(UPLOAD_FOLDER, exist_ok=True)

db = SQLAlchemy(app)

socketio = SocketIO(app, cors_allowed_origins=[])

login_manager = LoginManager(app)
login_manager.login_view = "login"


# Database model
class User(UserMixin, db.Model):
    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(80), unique=True, nullable=False)
    password = db.Column(db.String(255), nullable=False)


@login_manager.user_loader
def load_user(user_id):
    return db.session.get(User, int(user_id))


# Registration
@app.route("/register", methods=["GET", "POST"])
def register():
    if request.method == "POST":
        username = request.form["username"].strip()
        password = request.form["password"]

        if not username or len(password) < 8:
            flash("Enter a username and password of at least 8 characters.")
            return redirect(url_for("register"))

        if User.query.filter_by(username=username).first():
            flash("Username already exists.")
            return redirect(url_for("register"))

        user = User(
            username=username,
            password=generate_password_hash(password)
        )

        db.session.add(user)
        db.session.commit()

        flash("Registration successful. Please log in.")
        return redirect(url_for("login"))

    return render_template("register.html")


# Login
@app.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "POST":
        username = request.form["username"].strip()
        password = request.form["password"]

        user = User.query.filter_by(username=username).first()

        if user and check_password_hash(user.password, password):
            login_user(user)
            return redirect(url_for("home"))

        flash("Invalid username or password.")

    return render_template("login.html")


# Home
@app.route("/")
@login_required
def home():
    return render_template("index.html", username=current_user.username)


# Logout
@app.route("/logout")
@login_required
def logout():
    logout_user()
    return redirect(url_for("login"))


# File upload
@app.route("/upload", methods=["POST"])
@login_required
def upload():
    file = request.files.get("file")

    if not file or not file.filename:
        return {"error": "No file selected"}, 400

    filename = secure_filename(file.filename)

    if not filename:
        return {"error": "Invalid filename"}, 400

    saved_name = f"{current_user.id}_{filename}"
    file.save(os.path.join(UPLOAD_FOLDER, saved_name))

    return {
        "message": "File uploaded successfully",
        "filename": saved_name
    }


@app.route("/files/<filename>")
@login_required
def download_file(filename):
    if not filename.startswith(f"{current_user.id}_"):
        return {"error": "Access denied"}, 403

    return send_from_directory(
        UPLOAD_FOLDER, filename, as_attachment=True
    )


# WebRTC signaling and collaboration
@socketio.on("join-room")
def handle_join(data):
    if not current_user.is_authenticated:
        return

    room = str(data.get("room", "")).strip()

    if not room or len(room) > 50:
        return

    join_room(room)

    emit(
        "room-users",
        {"users": list(socketio.server.manager.rooms.get(
            "/", {}
        ).get(room, set()) - {request.sid})},
        to=request.sid
    )

    emit(
        "user-joined",
        {"sid": request.sid, "username": current_user.username},
        to=room,
        include_self=False
    )


@socketio.on("offer")
def handle_offer(data):
    emit("offer", {
        "offer": data["offer"],
        "from": request.sid
    }, to=data["target"])


@socketio.on("answer")
def handle_answer(data):
    emit("answer", {
        "answer": data["answer"],
        "from": request.sid
    }, to=data["target"])


@socketio.on("ice-candidate")
def handle_candidate(data):
    emit("ice-candidate", {
        "candidate": data["candidate"],
        "from": request.sid
    }, to=data["target"])


@socketio.on("leave-room")
def handle_leave(data):
    room = str(data.get("room", ""))
    leave_room(room)

    emit("user-left", {"sid": request.sid}, to=room)


@socketio.on("disconnect")
def handle_disconnect():
    if current_user.is_authenticated:
        rooms = socketio.server.manager.rooms.get("/", {})
        for room, members in list(rooms.items()):
            if request.sid in members:
                emit("user-left", {"sid": request.sid}, to=room)


@socketio.on("whiteboard-draw")
def handle_draw(data):
    if current_user.is_authenticated:
        room = str(data.get("room", ""))
        emit("whiteboard-draw", data, to=room, include_self=False)


@socketio.on("whiteboard-clear")
def handle_clear(data):
    if current_user.is_authenticated:
        emit(
            "whiteboard-clear",
            {},
            to=str(data.get("room", "")),
            include_self=False
        )


@socketio.on("meeting-chat")
def handle_chat(data):
    if current_user.is_authenticated:
        message = str(data.get("message", ""))[:1000]
        room = str(data.get("room", ""))

        if message.strip():
            emit("meeting-chat", {
                "username": current_user.username,
                "message": message
            }, to=room)


with app.app_context():
    db.create_all()


if __name__ == "__main__":
    socketio.run(
        app,
        host="127.0.0.1",
        port=5000,
        debug=True
    )
