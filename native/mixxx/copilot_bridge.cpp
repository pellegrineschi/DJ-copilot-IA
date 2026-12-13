// Mixxx 2.5.6 integration. Controls remain observational; a separate engine
// transaction can install verified bytes only into an empty authorized deck.
#include "copilot_bridge.h"
#include "bridge_server.h"
#include "copilot_operation.h"

#include <QFileInfo>
#include <QJsonArray>
#include <QJsonObject>
#include <QPointer>
#include <QTimer>
#include <QtDebug>
#include <array>
#include "control/controlobject.h"
#include "mixer/basetrackplayer.h"
#include "mixer/playermanager.h"
#include "track/track.h"

namespace {
class MixxxView final : public QObject {
  public:
    explicit MixxxView(PlayerManager* players) : QObject(players), m_players(players) {}
    ~MixxxView() override { cancelLoad(); delete m_server; }
    void ownServer(CopilotBridgeServer* server) { m_server = server; }
    bool safeContext(int target) const {
        auto* destination = m_players->getPlayer(QStringLiteral("[Channel%1]").arg(target));
        auto* source = m_players->getPlayer(QStringLiteral("[Channel%1]").arg(3 - target));
        if (!destination || !source || destination->getLoadedTrack() || !source->getLoadedTrack()) return false;
        const auto control = [](const QString& group, const QString& key) {
            return ControlObject::getControl(ConfigKey(group, key), ControlFlag::NoWarnIfMissing);
        };
        const auto* autoDj = control("[AutoDJ]", "enabled");
        if (!autoDj || autoDj->get() != 0) return false;
        for (int i = 1; i <= 2; ++i) {
            const auto group = QStringLiteral("[Channel%1]").arg(i);
            const auto* play = control(group, "play");
            const auto* loaded = control(group, "track_loaded");
            const auto* sync = control(group, "sync_mode");
            const auto* passthrough = control(group, "passthrough");
            const auto* vinyl = control(group, "vinylcontrol_enabled");
            if (!play || !loaded || !sync || sync->get() != 0 ||
                    (passthrough && passthrough->get() != 0) || (vinyl && vinyl->get() != 0) ||
                    (i == target ? (play->get() != 0 || loaded->get() != 0)
                                 : (play->get() <= 0 || loaded->get() <= 0))) return false;
        }
        return true;
    }
    bool authorizeLoad(int target, QString* error) {
        cancelLoad();
        const auto epoch = copilot::interventionEpoch.load(std::memory_order_acquire);
        auto* player = m_players->getPlayer(QStringLiteral("[Channel%1]").arg(target));
        auto* source = m_players->getPlayer(QStringLiteral("[Channel%1]").arg(3 - target));
        if (!safeContext(target) || !player->canLoadCopilot() ||
                copilot::interventionEpoch.load(std::memory_order_acquire) != epoch) {
            *error = "Se requiere destino vacío, origen reproduciendo, sin SYNC, Auto DJ, vinilo ni passthrough.";
            return false;
        }
        m_loadDeck = target; m_loadEpoch = epoch; m_loadSource = source->getLoadedTrack();
        m_loadDeadline = CopilotLoadOperation::Clock::now() + std::chrono::seconds(10);
        return true;
    }
    bool authorizationValid() const {
        return m_loadDeck && CopilotLoadOperation::Clock::now() < m_loadDeadline &&
                copilot::interventionEpoch.load(std::memory_order_acquire) == m_loadEpoch;
    }
    void cancelLoad() {
        m_loadDeck = 0; m_loadSource.reset();
        if (m_operation) m_operation->cancel();
    }
    void startLoad(const QString& id, int target, const QString& path, const QString& hash,
            CopilotBridgeServer::LoadValid valid, CopilotBridgeServer::LoadProgress progress,
            CopilotBridgeServer::LoadFinished finished) {
        if (!authorizationValid() || target != m_loadDeck || !safeContext(target)) {
            cancelLoad(); finished("STATE_CHANGED", "La autorización o el estado del deck cambió."); return;
        }
        auto* player = m_players->getPlayer(QStringLiteral("[Channel%1]").arg(target));
        auto* source = m_players->getPlayer(QStringLiteral("[Channel%1]").arg(3 - target));
        const auto sourceTrack = m_loadSource;
        const int remaining = static_cast<int>(std::chrono::duration_cast<std::chrono::milliseconds>(
                m_loadDeadline - CopilotLoadOperation::Clock::now()).count());
        auto operation = std::make_shared<CopilotLoadOperation>(id, hash, remaining, m_loadEpoch);
        operation->progress = std::move(progress);
        m_loadDeck = 0; m_operation = operation;
        const QPointer<MixxxView> guard(this);
        const QPointer<BaseTrackPlayer> sourceGuard(source);
        operation->validate = [guard, sourceGuard, sourceTrack, target, valid = std::move(valid)] {
            return valid && valid() && guard && sourceGuard && sourceGuard->getLoadedTrack() == sourceTrack &&
                    guard->safeContext(target);
        };
        auto connection = std::make_shared<QMetaObject::Connection>();
        *connection = connect(player, &BaseTrackPlayer::copilotLoadFinished, this,
                [this, connection, operation, finished](const QString& operationId,
                        const QString& code, const QString& detail) {
            if (operationId != operation->id) return;
            disconnect(*connection);
            if (m_operation == operation) m_operation.reset();
            finished(code, detail);
        });
        // Temporary tracks never export metadata to the original MP3 or mutate
        // Mixxx's music database. The verified source carries its original path.
        if (!player->loadCopilot(Track::newTemporary(path), operation)) {
            disconnect(*connection); operation->cancel(); m_operation.reset();
            finished("DECK_BUSY", "El motor rechazó la carga; el destino no estaba disponible.");
        }
    }
    QJsonArray snapshot() {
        QJsonArray decks;
        for (int i = 0; i < 2; ++i) {
            const auto group = QStringLiteral("[Channel%1]").arg(i + 1);
            auto* player = m_players->getPlayer(group);
            if (player && m_bound[i] != player) {
                m_bound[i] = player; m_confirmed[i].reset(); m_loading[i] = false; m_ambiguous[i] = false; ++m_revision[i];
                connect(player, &BaseTrackPlayer::loadingTrack, this, [this, i](TrackPointer, TrackPointer) {
                    // Mixxx 2.5.6 has no operation IDs and warns about overlapping
                    // loads. Quarantine identity until an explicit unload completes.
                    if (m_loading[i]) m_ambiguous[i] = true;
                    m_confirmed[i].reset(); m_loading[i] = true; ++m_revision[i];
                });
                connect(player, &BaseTrackPlayer::newTrackLoaded, this, [this, i](TrackPointer track) {
                    if (!m_ambiguous[i]) m_confirmed[i] = track;
                    m_loading[i] = false; ++m_revision[i];
                });
                connect(player, &BaseTrackPlayer::playerEmpty, this, [this, i] {
                    m_confirmed[i].reset(); m_loading[i] = false; m_ambiguous[i] = false; ++m_revision[i];
                });
                connect(player, &QObject::destroyed, this, [this, i] {
                    m_bound[i].clear(); m_confirmed[i].reset(); m_loading[i] = false; ++m_revision[i];
                });
            }
            const auto control = [&](const QString& key) {
                return player ? ControlObject::getControl(ConfigKey(group, key)) : nullptr;
            };
            const auto value = [&](const QString& key) { const auto* c = control(key); return c ? c->get() : 0.0; };
            const bool available = player && control("play") && control("track_loaded");
            const bool playing = value("play") > 0;
            const bool loaded = value("track_loaded") > 0;
            const double duration = value("duration");
            const double position = value("playposition") * duration;
            const double samples = value("track_samples");
            const double cue = value("cue_point");
            // Only the success signal is identity evidence. getLoadedTrack() alone
            // can already refer to a candidate still being decoded by a worker.
            auto confirmed = m_confirmed[i];
            if (!player || !loaded || m_loading[i] || player->getLoadedTrack() != confirmed) confirmed.reset();
            const auto path = confirmed ? QFileInfo(confirmed->getLocation()).canonicalFilePath() : QString();
            const QJsonObject signature{{"play", playing}, {"loaded", loaded}, {"loading", m_loading[i]},
                {"rate", value("rate_ratio")}, {"cue", cue}, {"sync", value("sync_mode")},
                {"scratch", value("scratch2_enable")}, {"position", playing ? 0 : position}};
            if (signature != m_signature[i]) { m_signature[i] = signature; ++m_revision[i]; }
            decks.append(QJsonObject{{"id", i + 1}, {"available", available},
                {"revision", static_cast<double>(m_revision[i])}, {"loaded", loaded}, {"playing", playing},
                {"loading", m_loading[i]}, {"path", path.isEmpty() ? QJsonValue() : QJsonValue(path)},
                {"title", confirmed ? confirmed->getTitle() : QString()},
                {"artist", confirmed ? confirmed->getArtist() : QString()},
                {"bpm", loaded && value("bpm") > 0 ? QJsonValue(value("bpm")) : QJsonValue()},
                {"originalBpm", loaded && value("file_bpm") > 0 ? QJsonValue(value("file_bpm")) : QJsonValue()},
                {"duration", loaded && duration > 0 ? QJsonValue(duration) : QJsonValue()},
                {"positionSeconds", loaded ? position : 0.0}, {"tempoRatio", value("rate_ratio")},
                {"cueSeconds", loaded && samples > 0 && cue >= 0 && cue < samples ? QJsonValue(cue / samples * duration) : QJsonValue()}});
        }
        return decks;
    }
  private:
    PlayerManager* m_players;
    CopilotBridgeServer* m_server = nullptr;
    CopilotLoadOperationPtr m_operation;
    TrackPointer m_loadSource;
    int m_loadDeck = 0;
    std::uint64_t m_loadEpoch = 0;
    CopilotLoadOperation::Clock::time_point m_loadDeadline;
    std::array<QPointer<BaseTrackPlayer>, 2> m_bound;
    std::array<TrackPointer, 2> m_confirmed;
    std::array<bool, 2> m_loading{};
    std::array<bool, 2> m_ambiguous{};
    std::array<quint64, 2> m_revision{};
    std::array<QJsonObject, 2> m_signature;
};
}

void startCopilotBridge(PlayerManager* players) {
    const auto directory = qEnvironmentVariable("DJ_COPILOT_NATIVE_DIR");
    if (directory.isEmpty()) return;
    auto* view = new MixxxView(players);
    QObject::connect(players, &PlayerManager::numberOfDecksChanged, view, [view] { view->snapshot(); });
    view->snapshot();
    // Bind before the first controller/library load even if the client is absent.
    auto* observer = new QTimer(view);
    QObject::connect(observer, &QTimer::timeout, view, [view] { view->snapshot(); });
    observer->start(100);
    CopilotBridgeServer::Loader loader;
    // Explicit development gate until engine concurrency/integration validation
    // is complete. It cannot add a loader to an observer-only binary.
    if (qEnvironmentVariable("DJ_COPILOT_ENABLE_EMPTY_LOAD") == "1") {
        loader.authorize = [view](int deck, QString* error) { return view->authorizeLoad(deck, error); };
        loader.authorizationValid = [view] { return view->authorizationValid(); };
        loader.cancel = [view] { view->cancelLoad(); };
        loader.start = [view](QString id, int deck, QString path, QString hash,
                CopilotBridgeServer::LoadValid valid, CopilotBridgeServer::LoadProgress progress,
                CopilotBridgeServer::LoadFinished finished) {
            view->startLoad(id, deck, path, hash, std::move(valid), std::move(progress), std::move(finished));
        };
    }
    auto* server = new CopilotBridgeServer(directory, qEnvironmentVariable("DJ_COPILOT_MUSIC_ROOT"),
            "mixxx-2.5.6", [view] { return view->snapshot(); }, view, std::move(loader));
    view->ownServer(server);
    QString error;
    if (!server->start(&error)) {
        qWarning() << "DJ Copilot IPC disabled:" << error;
        delete view;
    } else {
        qInfo() << "DJ Copilot IPC: native observer; empty-deck loading requires its explicit development gate.";
    }
}
