#pragma once

#include <QJsonArray>
#include <QJsonObject>
#include <QLocalServer>
#include <QLocalSocket>
#include <QObject>
#include <QPointer>
#include <QSet>
#include <QTimer>
#include <functional>

// The transport never writes controls. Optional hooks are supplied only by the
// patched Mixxx engine; an observer/fixture has no loading implementation.
class CopilotBridgeServer final : public QObject {
  public:
    using Snapshot = std::function<QJsonArray()>;
    using LoadFinished = std::function<void(QString code, QString detail)>;
    using LoadProgress = std::function<void(QString state)>;
    using LoadValid = std::function<bool()>;
    struct Loader {
        std::function<bool(int, QString*)> authorize;
        std::function<bool()> authorizationValid;
        std::function<void(QString, int, QString, QString, LoadValid, LoadProgress, LoadFinished)> start;
        std::function<void()> cancel;
    };
    CopilotBridgeServer(QString directory, QString musicRoot, QString provider,
            Snapshot snapshot, QObject* parent = nullptr, Loader loader = {});
    ~CopilotBridgeServer() override;
    bool start(QString* error);

  private:
    void accept();
    void read(QLocalSocket* socket);
    void message(QLocalSocket* socket, const QJsonObject& request);
    void send(QLocalSocket* socket, const QJsonObject& object);
    void reply(QLocalSocket* socket, const QString& id, bool ok,
            const QString& code, const QString& detail, QJsonObject value = {});
    void tick();
    void revoke();
    void revokeLoad();
    bool loadingSupported() const;
    void loadMessage(QLocalSocket* socket, const QString& id,
            const QString& command, const QJsonObject& payload);
    bool expected(const QJsonObject& payload, const QJsonArray& decks) const;
    QString m_directory, m_musicRoot, m_provider, m_token, m_session;
    Snapshot m_snapshot;
    Loader m_loader;
    QLocalServer m_server;
    QTimer m_timer;
    QPointer<QLocalSocket> m_client;
    QSet<QString> m_seen;
    quint64 m_sequence = 0;
    qint64 m_lastRequest = 0, m_authorizedUntil = 0;
    int m_authorizedDeck = 0;
    QJsonArray m_authorizedRevisions;
    int m_loadAuthorizedDeck = 0;
    qint64 m_loadAuthorizedUntil = 0;
    QJsonArray m_loadAuthorizedRevisions;
    QString m_loadPending;
    bool m_ownsEndpoint = false;
};
