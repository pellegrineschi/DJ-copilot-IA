#include "bridge_server.h"

#include <QDateTime>
#include <QDir>
#include <QFileInfo>
#include <QJsonDocument>
#include <QJsonParseError>
#include <QRandomGenerator>
#include <QRegularExpression>
#include <QUuid>
#include <cmath>
#include <cerrno>
#include <fcntl.h>
#include <poll.h>
#include <sys/stat.h>
#include <sys/socket.h>
#include <unistd.h>

namespace {
constexpr int kFrameLimit = 65536;
qint64 now() { return QDateTime::currentMSecsSinceEpoch(); }
bool privateDirectory(const QString& path) {
    struct stat info{};
    const auto bytes = QFile::encodeName(path);
    return ::lstat(bytes.constData(), &info) == 0 && S_ISDIR(info.st_mode) &&
            info.st_uid == ::getuid() && (info.st_mode & 0777) == 0700 &&
            QFileInfo(path).canonicalFilePath() == path;
}
bool exactKeys(const QJsonObject& object, const QStringList& keys) {
    for (auto it = object.begin(); it != object.end(); ++it)
        if (!keys.contains(it.key())) return false;
    return true;
}
QJsonArray revisions(const QJsonArray& decks) {
    QJsonArray result;
    for (const auto& deck : decks) result.append(deck.toObject().value("revision"));
    return result;
}
const QRegularExpression kId(QStringLiteral("^[a-zA-Z0-9-]{1,64}$"));
}

CopilotBridgeServer::CopilotBridgeServer(QString directory, QString musicRoot,
        QString provider, Snapshot snapshot, QObject* parent, Loader loader)
        : QObject(parent), m_directory(std::move(directory)),
          m_musicRoot(QFileInfo(musicRoot).canonicalFilePath()),
          m_provider(std::move(provider)), m_snapshot(std::move(snapshot)),
          m_loader(std::move(loader)) {
    connect(&m_server, &QLocalServer::newConnection, this, [this] { accept(); });
    connect(&m_timer, &QTimer::timeout, this, [this] { tick(); });
}

bool CopilotBridgeServer::start(QString* error) {
    if (!privateDirectory(m_directory) || m_directory.toUtf8().size() > 85) {
        *error = "Directorio IPC debe ser canónico, privado (0700), del usuario y de ruta corta.";
        return false;
    }
    if (m_musicRoot.isEmpty() || !QFileInfo(m_musicRoot).isDir()) {
        *error = "La raíz de música debe ser un directorio existente.";
        return false;
    }
    // Only a filesystem Unix socket. No abstract/public socket and no stale unlink.
    m_server.setSocketOptions(QLocalServer::UserAccessOption);
    m_server.setMaxPendingConnections(4);
    if (!m_server.listen(m_directory + "/bridge.sock")) {
        *error = m_server.errorString(); return false;
    }
    const auto tokenPath = QFile::encodeName(m_directory + "/token");
    const int fd = ::open(tokenPath.constData(), O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (fd < 0) { *error = "No se puede crear un token nuevo; usá una sesión IPC vacía."; m_server.close(); return false; }
    QByteArray random;
    for (int i = 0; i < 8; ++i) {
        const quint32 value = QRandomGenerator::system()->generate();
        random.append(reinterpret_cast<const char*>(&value), sizeof(value));
    }
    m_token = QString::fromLatin1(random.toHex());
    const auto token = m_token.toLatin1();
    const auto written = ::write(fd, token.constData(), token.size());
    ::close(fd);
    m_ownsEndpoint = true;
    if (written != token.size()) { *error = "No se pudo guardar el token IPC."; m_server.close(); return false; }
    m_timer.start(250);
    return true;
}

CopilotBridgeServer::~CopilotBridgeServer() {
    m_timer.stop();
    revokeLoad();
    if (m_client) { m_client->disconnect(this); m_client->abort(); }
    m_server.close();
    if (m_ownsEndpoint) QFile::remove(m_directory + "/token");
}

void CopilotBridgeServer::accept() {
    while (m_server.hasPendingConnections()) {
        auto* socket = m_server.nextPendingConnection();
        struct ucred peer{}; socklen_t length = sizeof(peer);
        if (::getsockopt(socket->socketDescriptor(), SOL_SOCKET, SO_PEERCRED, &peer, &length) != 0 ||
                peer.uid != ::getuid() || m_client || findChildren<QLocalSocket*>().size() >= 4) {
            socket->abort(); socket->deleteLater(); continue;
        }
        socket->setParent(this);
        socket->setReadBufferSize(kFrameLimit + 1);
        connect(socket, &QLocalSocket::readyRead, this, [this, socket] { read(socket); });
        connect(socket, &QLocalSocket::disconnected, this, [this, socket] {
            if (m_client == socket) {
                m_client.clear(); revoke(); revokeLoad(); m_loadPending.clear();
                m_session.clear(); m_seen.clear();
            }
            socket->deleteLater();
        });
        QTimer::singleShot(3000, socket, [this, socket] { if (m_client != socket) socket->abort(); });
    }
}

void CopilotBridgeServer::send(QLocalSocket* socket, const QJsonObject& object) {
    if (!socket || socket->state() != QLocalSocket::ConnectedState) return;
    if (socket->bytesToWrite() > 4 * kFrameLimit) { socket->abort(); return; }
    socket->write(QJsonDocument(object).toJson(QJsonDocument::Compact) + '\n');
}
void CopilotBridgeServer::reply(QLocalSocket* socket, const QString& id, bool ok,
        const QString& code, const QString& detail, QJsonObject value) {
    send(socket, {{"type", "reply"}, {"id", id}, {"session", m_session},
            {"ok", ok}, {"code", code}, {"message", detail}, {"value", value}});
}
void CopilotBridgeServer::read(QLocalSocket* socket) {
    while (socket->canReadLine()) {
        const auto line = socket->readLine(kFrameLimit + 1);
        QJsonParseError error;
        const auto document = QJsonDocument::fromJson(line, &error);
        if (line.size() > kFrameLimit || !line.endsWith('\n') || error.error != QJsonParseError::NoError || !document.isObject()) {
            socket->abort(); return;
        }
        message(socket, document.object());
        if (socket->state() != QLocalSocket::ConnectedState) return;
    }
    if (socket->bytesAvailable() >= kFrameLimit) socket->abort();
}
void CopilotBridgeServer::revoke() {
    m_authorizedDeck = 0; m_authorizedUntil = 0; m_authorizedRevisions = {};
}
bool CopilotBridgeServer::loadingSupported() const {
    return m_provider == "mixxx-2.5.6" && m_loader.authorize &&
            m_loader.authorizationValid && m_loader.start && m_loader.cancel;
}
void CopilotBridgeServer::revokeLoad() {
    m_loadAuthorizedDeck = 0; m_loadAuthorizedUntil = 0; m_loadAuthorizedRevisions = {};
    if (m_loader.cancel) m_loader.cancel();
}
bool CopilotBridgeServer::expected(const QJsonObject& payload, const QJsonArray& decks) const {
    return decks.size() == 2 && payload.value("revisions").isArray() &&
            payload.value("revisions").toArray() == revisions(decks) &&
            decks[0].toObject().value("available").toBool() && decks[1].toObject().value("available").toBool();
}
void CopilotBridgeServer::tick() {
    if (!m_client) return;
    if (now() - m_lastRequest > 3000 || now() < m_lastRequest) { m_client->abort(); return; }
    const auto decks = m_snapshot();
    if (m_authorizedDeck && (now() > m_authorizedUntil || revisions(decks) != m_authorizedRevisions)) revoke();
    if (m_loadAuthorizedDeck && (now() > m_loadAuthorizedUntil ||
            revisions(decks) != m_loadAuthorizedRevisions || !m_loader.authorizationValid())) revokeLoad();
    send(m_client, {{"type", "state"}, {"session", m_session},
            {"sequence", static_cast<double>(++m_sequence)}, {"sentAt", static_cast<double>(now())},
            {"decks", decks}, {"authorizedDeck", m_authorizedDeck},
            {"authorizedUntil", static_cast<double>(m_authorizedUntil)},
            {"loadAuthorizedDeck", m_loadAuthorizedDeck},
            {"loadAuthorizedUntil", static_cast<double>(m_loadAuthorizedUntil)}});
}
void CopilotBridgeServer::message(QLocalSocket* socket, const QJsonObject& request) {
    const auto id = request.value("id").toString();
    if (!kId.match(id).hasMatch()) { socket->abort(); return; }
    if (m_client != socket) {
        if (m_client || !exactKeys(request, {"id", "type", "protocol", "token"}) ||
                request.value("type") != "hello" || request.value("protocol") != 1 ||
                request.value("token").toString() != m_token) { socket->abort(); return; }
        m_client = socket; m_session = QUuid::createUuid().toString(QUuid::WithoutBraces);
        m_seen.clear(); m_sequence = 0; m_lastRequest = now(); revoke(); revokeLoad();
        const bool load = loadingSupported();
        reply(socket, id, true, "HELLO", load
                ? "Mixxx experimental: carga verificada solo sobre deck vacío autorizado; BPM/CUE manuales."
                : "Puente nativo: observación y comprobación; carga deshabilitada.",
                {{"protocol", 1}, {"provider", m_provider},
                 {"build", load ? "copilot-2.5.6-empty-load-1" : "copilot-2.5.6-observer-1"},
                 {"capabilities", QJsonObject{{"trackIdentity", true}, {"loadByPath", load},
                     {"transaction", load ? QJsonValue("empty-deck-load-v1") : QJsonValue()},
                     {"tempo", false}, {"cue", false}, {"preflight", true}}}});
        tick(); return;
    }
    if (!exactKeys(request, {"id", "type", "session", "command", "payload"}) ||
            request.value("type") != "request" || request.value("session") != m_session ||
            !request.value("payload").isObject()) { socket->abort(); return; }
    m_lastRequest = now();
    if (m_seen.contains(id)) { reply(socket, id, false, "DUPLICATE", "ID de operación repetido; no se reejecutó."); return; }
    if (m_seen.size() >= 4096) { socket->abort(); return; }
    // Heartbeats do not occupy the operation deduplication set.
    const auto command = request.value("command").toString();
    if (command != "ping") m_seen.insert(id);
    const auto payload = request.value("payload").toObject();
    if (command == "ping" && payload.isEmpty()) { reply(socket, id, true, "PONG", "Conexión vigente."); return; }
    if ((command == "cancel" || command == "reserve") && payload.isEmpty()) {
        revoke(); revokeLoad(); reply(socket, id, true, "CANCELLED",
                "Permisos revocados y carga pendiente cancelada. Un archivo ya cargado permanece bajo control del DJ."); tick(); return;
    }
    if ((command == "authorizeLoad" || command == "load") && loadingSupported()) {
        loadMessage(socket, id, command, payload); return;
    }
    if (command == "prepare" || command == "load" || command == "tempo" || command == "cue") {
        reply(socket, id, false, "ATOMIC_LOAD_UNAVAILABLE",
                "Carga deshabilitada: falta el commit atómico cancelable dentro del motor de Mixxx. No se modificó ningún control."); return;
    }
    const auto decks = m_snapshot();
    if (command == "authorize") {
        if (!m_loadPending.isEmpty()) {
            reply(socket, id, false, "DECK_BUSY", "Hay una carga en curso."); return;
        }
        revokeLoad();
        if (!exactKeys(payload, {"deckId", "revisions", "replace"}) || !expected(payload, decks) ||
                !payload.value("replace").isBool() || (payload.value("deckId") != 1 && payload.value("deckId") != 2)) {
            reply(socket, id, false, "CONFLICT", "Datos de autorización inválidos o decks cambiados."); return;
        }
        const int target = payload.value("deckId").toInt();
        const auto deck = decks[target - 1].toObject();
        if (deck.value("playing").toBool() || deck.value("loading").toBool() ||
                (deck.value("loaded").toBool() && !payload.value("replace").toBool())) {
            reply(socket, id, false, "OCCUPIED", "Deck activo, cargando u ocupado sin permiso explícito."); return;
        }
        m_authorizedDeck = target; m_authorizedUntil = now() + 10000; m_authorizedRevisions = revisions(decks);
        reply(socket, id, true, "AUTHORIZED_PREFLIGHT", "Autorizado para comprobar durante 10 s. Carga real deshabilitada."); tick(); return;
    }
    if (command == "inspect") {
        if (!exactKeys(payload, {"deckId", "revisions", "path"}) || !expected(payload, decks) ||
                payload.value("deckId") != m_authorizedDeck || !m_authorizedDeck ||
                now() > m_authorizedUntil || revisions(decks) != m_authorizedRevisions) {
            revoke(); reply(socket, id, false, "CONFLICT", "Falta autorización vigente o cambió algún deck."); return;
        }
        const int target = m_authorizedDeck; revoke(); // Single-use, including failures.
        const auto path = payload.value("path").toString();
        const QFileInfo file(path);
        const auto canonical = file.canonicalFilePath();
        const auto targetDeck = decks[target - 1].toObject();
        const auto sourceDeck = decks[2 - target].toObject();
        if (targetDeck.value("playing").toBool() || targetDeck.value("loading").toBool() ||
                !sourceDeck.value("playing").toBool() || sourceDeck.value("loading").toBool()) {
            reply(socket, id, false, "UNSAFE", "Se necesita un único deck activo y el destino detenido."); return;
        }
        if (path.size() > 4096 || path.contains(QChar(0)) || !file.isAbsolute() ||
                canonical != path || !file.isFile() || !file.isReadable() ||
                file.suffix().compare("mp3", Qt::CaseInsensitive) != 0 ||
                !canonical.startsWith(m_musicRoot + "/")) {
            reply(socket, id, false, "INVALID_PATH", "Se requiere MP3 existente, legible y canónico dentro de la raíz de música autorizada."); return;
        }
        reply(socket, id, true, "PREFLIGHT_ONLY", "Archivo y estados comprobados. No se cargó ni preparó una canción.",
                {{"path", canonical}, {"bytes", static_cast<double>(file.size())}, {"deckId", target}, {"loaded", false}, {"prepared", false}});
        tick(); return;
    }
    reply(socket, id, false, "UNKNOWN_COMMAND", "Comando no admitido.");
}

void CopilotBridgeServer::loadMessage(QLocalSocket* socket, const QString& id,
        const QString& command, const QJsonObject& payload) {
    if (!m_loadPending.isEmpty()) {
        reply(socket, id, false, "DECK_BUSY", "Ya existe una carga en curso."); return;
    }
    const auto decks = m_snapshot();
    if (!exactKeys(payload, command == "authorizeLoad"
                    ? QStringList{"deckId", "revisions"}
                    : QStringList{"deckId", "revisions", "path", "hash"}) ||
            !expected(payload, decks) ||
            (payload.value("deckId") != 1 && payload.value("deckId") != 2)) {
        revokeLoad(); reply(socket, id, false, "STATE_CHANGED", "La revisión de los decks cambió."); return;
    }
    const int target = payload.value("deckId").toInt();
    const auto targetDeck = decks[target - 1].toObject();
    const auto sourceDeck = decks[2 - target].toObject();
    if (targetDeck.value("loaded").toBool() || targetDeck.value("playing").toBool() ||
            targetDeck.value("loading").toBool() || !sourceDeck.value("playing").toBool() ||
            sourceDeck.value("loading").toBool()) {
        revokeLoad(); reply(socket, id, false, "DECK_BUSY",
                "Se necesita un deck reproduciendo y otro realmente vacío; una pausa no libera el destino."); return;
    }
    if (command == "authorizeLoad") {
        revoke(); revokeLoad();
        QString error;
        if (!m_loader.authorize(target, &error)) {
            reply(socket, id, false, "DECK_BUSY", error); return;
        }
        m_loadAuthorizedDeck = target;
        m_loadAuthorizedUntil = now() + 10000;
        m_loadAuthorizedRevisions = revisions(decks);
        reply(socket, id, true, "AUTHORIZED_LOAD",
                "Deck vacío autorizado por 10 s para una sola carga verificada. BPM/CUE manuales.");
        tick(); return;
    }
    if (target != m_loadAuthorizedDeck || now() > m_loadAuthorizedUntil ||
            revisions(decks) != m_loadAuthorizedRevisions || !m_loader.authorizationValid()) {
        revokeLoad(); reply(socket, id, false, "STATE_CHANGED", "Falta autorización de carga vigente."); return;
    }
    // Consume before validating bytes, including failing requests. This is not
    // revokeLoad(): the engine authorization must survive into its one commit.
    m_loadAuthorizedDeck = 0; m_loadAuthorizedUntil = 0; m_loadAuthorizedRevisions = {};
    const auto path = payload.value("path").toString();
    const auto hash = payload.value("hash").toString();
    const QFileInfo file(path);
    if (path.isEmpty() || path.size() > 4096 || path.contains(QChar(0)) ||
            !file.isAbsolute() || file.canonicalFilePath() != path || !file.isFile() ||
            !file.isReadable() || file.suffix().compare("mp3", Qt::CaseInsensitive) != 0 ||
            !path.startsWith(m_musicRoot + "/")) {
        revokeLoad(); reply(socket, id, false, "FILE_NOT_FOUND",
                "Se requiere un MP3 canónico y legible dentro de la raíz autorizada."); return;
    }
    if (!QRegularExpression(QStringLiteral("^[0-9a-f]{64}$")).match(hash).hasMatch()) {
        revokeLoad(); reply(socket, id, false, "FILE_CHANGED", "Falta el hash del archivo importado."); return;
    }
    m_loadPending = id;
    send(socket, {{"type", "operation"}, {"session", m_session}, {"id", id},
            {"state", "PREPARING"}, {"message", "Verificando una copia inmutable del MP3 antes de cargar."}});
    const QPointer<CopilotBridgeServer> guard(this);
    const QPointer<QLocalSocket> client(socket);
    const auto session = m_session;
    m_loader.start(id, target, path, hash,
            [guard, client, session, id] {
        // Recheck synchronously at the engine's final validation, even if Qt's
        // heartbeat/disconnect event has not yet been dispatched on the GUI.
        if (!guard || !client || guard->m_client != client || guard->m_session != session ||
                guard->m_loadPending != id || client->state() != QLocalSocket::ConnectedState)
            return false;
        const auto age = now() - guard->m_lastRequest;
        if (age < 0 || age > 3000) return false;
        struct pollfd descriptor{static_cast<int>(client->socketDescriptor()), POLLIN | POLLRDHUP, 0};
        if (::poll(&descriptor, 1, 0) < 0 ||
                (descriptor.revents & (POLLRDHUP | POLLHUP | POLLERR | POLLNVAL))) return false;
        char byte;
        const auto peek = ::recv(client->socketDescriptor(), &byte, 1, MSG_PEEK | MSG_DONTWAIT);
        return peek > 0 || (peek < 0 && (errno == EAGAIN || errno == EWOULDBLOCK));
    },
            [guard, client, session, id](QString state) {
        if (!guard || !client || guard->m_client != client || guard->m_session != session ||
                guard->m_loadPending != id || state != "LOADING") return;
        guard->send(client, {{"type", "operation"}, {"session", session}, {"id", id},
                {"state", state}, {"message", "MP3 verificado; comprobando el commit condicional del deck vacío."}});
    },
            [guard, client, session, id, target, path, hash](QString code, QString detail) {
        // Completion is delivered on the GUI thread. A former session can never
        // acknowledge a new connection, nor resurrect an old operation.
        if (!guard || !client || guard->m_client != client || guard->m_session != session ||
                guard->m_loadPending != id) return;
        guard->m_loadPending.clear();
        auto decks = guard->m_snapshot();
        const auto deck = decks[target - 1].toObject();
        if (code == "LOADED" && (!deck.value("loaded").toBool() ||
                deck.value("loading").toBool() || deck.value("playing").toBool() ||
                deck.value("path") != path)) {
            code = "STATE_CHANGED";
            detail = "El DJ intervino después de cargar. No se confirmó preparación ni se alteró su acción.";
        }
        if (code == "LOADED") {
            guard->reply(client, id, true, code, detail,
                    {{"operationId", id}, {"deckId", target}, {"path", path}, {"hash", hash},
                     {"loaded", true}, {"prepared", false}, {"playing", false}, {"state", "LOADED"},
                     {"manualSteps", QJsonArray{"tempo", "cue"}}});
        } else {
            guard->reply(client, id, false, code, detail);
        }
        guard->tick();
    });
}
