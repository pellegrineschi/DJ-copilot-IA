// TEST ONLY: exercises the production Unix transport with an injected loader.
// No Mixxx engine, audio decoder, controller, or user music is accessed.
#include "bridge_server.h"

#include <QCoreApplication>
#include <QDir>
#include <QElapsedTimer>
#include <QFile>
#include <QJsonDocument>
#include <QList>
#include <QLocalSocket>
#include <QTemporaryDir>
#include <QThread>
#include <cstdio>
#include <memory>
#include <stdexcept>
#include <sys/socket.h>

namespace {
void require(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}

template<typename Predicate>
void until(Predicate predicate) {
    QElapsedTimer timer;
    timer.start();
    while (!predicate()) {
        require(timer.elapsed() < 2500, "Timeout in native session harness");
        QCoreApplication::processEvents();
        QThread::msleep(1);
    }
}

struct CapturedLoad {
    CopilotBridgeServer::LoadValid valid;
    CopilotBridgeServer::LoadProgress progress;
    CopilotBridgeServer::LoadFinished finish;
    bool cancelled = false;
};

class Rig final {
  public:
    Rig() : root(QStringLiteral("/tmp/copilot-lease-XXXXXX")) {
        require(root.isValid(), "Cannot create private test directory");
        ipc = root.path() + QStringLiteral("/ipc");
        music = root.path() + QStringLiteral("/music");
        require(QDir().mkdir(ipc) && QDir().mkdir(music), "Cannot create test subdirectories");
        require(QFile::setPermissions(ipc, QFileDevice::ReadOwner | QFileDevice::WriteOwner |
                        QFileDevice::ExeOwner), "Cannot protect IPC directory");
        path = music + QStringLiteral("/test-only.mp3");
        QFile file(path);
        require(file.open(QIODevice::WriteOnly), "Cannot create temporary route fixture");
        file.write("TEST ONLY: not audio and never decoded");
        file.close();

        CopilotBridgeServer::Loader loader;
        loader.authorize = [this](int target, QString*) {
            authorized = target == 2;
            return authorized;
        };
        loader.authorizationValid = [this] { return authorized; };
        loader.cancel = [this] {
            authorized = false;
            if (load) load->cancelled = true;
        };
        loader.start = [this](QString, int, QString, QString,
                               CopilotBridgeServer::LoadValid valid,
                               CopilotBridgeServer::LoadProgress progress,
                               CopilotBridgeServer::LoadFinished finish) {
            authorized = false;
            load = std::make_shared<CapturedLoad>(CapturedLoad{
                    std::move(valid), std::move(progress), std::move(finish), false});
        };
        // This string selects the engine transport branch inside this isolated
        // harness only. The executable never advertises itself to DJ Copilot.
        server = std::make_unique<CopilotBridgeServer>(ipc, music, QStringLiteral("mixxx-2.5.6"),
                [this] { return QJsonArray{
                    QJsonObject{{"id", 1}, {"available", true}, {"revision", 1},
                        {"loaded", true}, {"playing", true}, {"loading", false}, {"path", path}},
                    QJsonObject{{"id", 2}, {"available", true}, {"revision", 1},
                        {"loaded", false}, {"playing", false}, {"loading", false}, {"path", QJsonValue()}}};
                }, nullptr, std::move(loader));
        QString error;
        require(server->start(&error), error.toUtf8().constData());
    }

    ~Rig() {
        // Loader callbacks capture this; destroy the server while all state
        // and the private directory still exist.
        server.reset();
    }

    QString connectClient(QLocalSocket& socket, const QString& id) {
        socket.connectToServer(ipc + QStringLiteral("/bridge.sock"));
        until([&] { return socket.state() == QLocalSocket::ConnectedState; });
        QFile file(ipc + QStringLiteral("/token"));
        require(file.open(QIODevice::ReadOnly), "Cannot read test token");
        send(socket, {{"id", id}, {"type", "hello"}, {"protocol", 1},
                             {"token", QString::fromLatin1(file.readAll())}});
        const auto reply = awaitReply(socket, id);
        require(reply.value("code") == "HELLO", "Authentication failed in test harness");
        return reply.value("session").toString();
    }

    void begin(QLocalSocket& socket, const QString& session) {
        request(socket, session, "authorize", "authorizeLoad",
                {{"deckId", 2}, {"revisions", QJsonArray{1, 1}}});
        require(awaitReply(socket, "authorize").value("code") == "AUTHORIZED_LOAD",
                "Cannot authorize test loader");
        request(socket, session, "load-operation", "load",
                {{"deckId", 2}, {"revisions", QJsonArray{1, 1}},
                    {"path", path}, {"hash", QString(64, 'a')}});
        until([this] { return static_cast<bool>(load); });
        require(load->valid(), "Live authenticated session was unexpectedly invalid");
    }

    void collect(QLocalSocket& socket) {
        while (socket.canReadLine())
            messages.append(QJsonDocument::fromJson(socket.readLine()).object());
    }

    QJsonObject awaitReply(QLocalSocket& socket, const QString& id) {
        QJsonObject found;
        until([&] {
            collect(socket);
            for (const auto& message : messages) {
                if (message.value("type") == "reply" && message.value("id") == id) {
                    found = message;
                    return true;
                }
            }
            return false;
        });
        return found;
    }

    static void request(QLocalSocket& socket, const QString& session,
            const QString& id, const QString& command, const QJsonObject& payload) {
        send(socket, {{"id", id}, {"type", "request"}, {"session", session},
                            {"command", command}, {"payload", payload}});
    }

    static void send(QLocalSocket& socket, const QJsonObject& object) {
        const auto bytes = QJsonDocument(object).toJson(QJsonDocument::Compact) + '\n';
        require(socket.write(bytes) == bytes.size(), "Cannot write test IPC frame");
        socket.flush();
    }

    QTemporaryDir root;
    QString ipc, music, path;
    bool authorized = false;
    std::shared_ptr<CapturedLoad> load;
    QList<QJsonObject> messages;
    std::unique_ptr<CopilotBridgeServer> server;
};

void expiredLeaseWithoutQtDispatch() {
    Rig rig;
    QLocalSocket client;
    const auto session = rig.connectClient(client, "hello-lease");
    rig.begin(client, session);
    // Intentionally stall the GUI loop. The periodic timer cannot revoke the
    // session; the callback used immediately before CAS must reject it itself.
    QThread::msleep(3100);
    require(client.state() == QLocalSocket::ConnectedState, "Test dispatched disconnect unexpectedly");
    require(!rig.load->valid(), "Expired lease could still commit before the Qt timer ran");
}

void remoteFinWithoutQtDispatch() {
    Rig rig;
    QLocalSocket client;
    const auto session = rig.connectClient(client, "hello-fin");
    rig.begin(client, session);
    require(::shutdown(client.socketDescriptor(), SHUT_WR) == 0, "Cannot half-close test client");
    // No processEvents between FIN and validation: Qt still considers the
    // connection established, but the Unix peer has already gone away.
    require(client.state() == QLocalSocket::ConnectedState, "Test disconnected synchronously");
    require(!rig.load->valid(), "Remote FIN could still commit before disconnected was dispatched");
}

void remoteFinWithUnreadBytesCannotLookAlive() {
    Rig rig;
    QLocalSocket client;
    const auto session = rig.connectClient(client, "hello-fin-buffered");
    rig.begin(client, session);
    Rig::request(client, session, "ping-before-fin", "ping", {});
    require(::shutdown(client.socketDescriptor(), SHUT_WR) == 0, "Cannot close buffered test client");
    // A positive MSG_PEEK result alone is insufficient: pending data can hide
    // the EOF until it is drained, while POLLRDHUP already records the FIN.
    require(!rig.load->valid(), "Unread bytes hid a closed peer from final validation");
}

void formerSessionCannotValidateOrAcknowledgeNewClient() {
    Rig rig;
    QLocalSocket first;
    const auto firstSession = rig.connectClient(first, "hello-first");
    rig.begin(first, firstSession);
    const auto old = rig.load;
    first.abort();
    until([&] { return old->cancelled; });
    QLocalSocket second;
    const auto secondSession = rig.connectClient(second, "hello-second");
    require(firstSession != secondSession, "Reconnect reused old session identifier");
    require(!old->valid(), "Former session could still validate after reconnect");
    rig.messages.clear();
    rig.collect(second);
    rig.messages.clear();
    old->progress("LOADING");
    old->finish("LOADED", "TEST ONLY stale result");
    Rig::request(second, secondSession, "ping-new", "ping", {});
    require(rig.awaitReply(second, "ping-new").value("code") == "PONG", "New session stopped working");
    for (const auto& message : rig.messages)
        require(message.value("id") != "load-operation", "Old operation acknowledged a new session");
}
} // namespace

int main(int argc, char** argv) {
    QCoreApplication app(argc, argv);
    try {
        expiredLeaseWithoutQtDispatch();
        remoteFinWithoutQtDispatch();
        remoteFinWithUnreadBytesCannotLookAlive();
        formerSessionCannotValidateOrAcknowledgeNewClient();
    } catch (const std::exception& error) {
        std::fprintf(stderr, "TEST ONLY native session harness FAILED: %s\n", error.what());
        return 1;
    }
    std::puts("TEST ONLY: 4 native transport session/lease checks passed. No Mixxx/audio load performed.");
    return 0;
}
