// Integration tests linked into the full Mixxx test binary. These use the real
// decoder, CachingReader worker, EngineBuffer and BaseTrackPlayer. Audio is
// rendered in memory; no sound device, controller or user MP3 is accessed.
#include <gtest/gtest.h>

#include <QCoreApplication>
#include <QCryptographicHash>
#include <QElapsedTimer>
#include <QFile>
#include <QFileInfo>
#include <QLibrary>
#include <QTest>
#include <QUuid>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <memory>
#include <thread>
#include <vector>

#include "copilot/copilot_candidate.h"
#include "copilot/copilot_operation.h"
#include "control/controlproxy.h"
#include "test/signalpathtest.h"
#include "track/cue.h"
#include "util/rotary.h"

class CopilotEngineTest : public BaseSignalPathTest {
  protected:
    struct Outcome {
        bool finished = false;
        QString code;
        QString detail;
    };
    using OutcomePtr = std::shared_ptr<Outcome>;

    TrackPointer candidate(const QString& filename = QStringLiteral("cover-test-jpg.mp3")) {
        const auto source = getTestDir().filePath(QStringLiteral("id3-test-data/") + filename);
        const auto path = getTestDataDir().filePath(
                QUuid::createUuid().toString(QUuid::WithoutBraces) + QStringLiteral(".mp3"));
        EXPECT_TRUE(QFile::copy(source, path));
        return Track::newTemporary(QFileInfo(path).canonicalFilePath());
    }

    TrackPointer toneCandidate(double frequency) {
        // Generate two audibly different, valid MP3s for the stale-cache test.
        // LAME is already a required Mixxx runtime dependency. Resolve its API
        // here to avoid changing the test executable's build dependencies.
        QLibrary lame(QStringLiteral("mp3lame"), 0);
        EXPECT_TRUE(lame.load());
        const auto init = reinterpret_cast<void* (*)()>(lame.resolve("lame_init"));
        const auto sampleRate = reinterpret_cast<int (*)(void*, int)>(lame.resolve("lame_set_in_samplerate"));
        const auto channels = reinterpret_cast<int (*)(void*, int)>(lame.resolve("lame_set_num_channels"));
        const auto params = reinterpret_cast<int (*)(void*)>(lame.resolve("lame_init_params"));
        const auto encode = reinterpret_cast<int (*)(void*, const float*, const float*, int, unsigned char*, int)>(
                lame.resolve("lame_encode_buffer_ieee_float"));
        const auto flush = reinterpret_cast<int (*)(void*, unsigned char*, int)>(lame.resolve("lame_encode_flush"));
        const auto close = reinterpret_cast<int (*)(void*)>(lame.resolve("lame_close"));
        if (!init || !sampleRate || !channels || !params || !encode || !flush || !close) {
            ADD_FAILURE() << "No se pudo abrir la API LAME de Mixxx";
            return {};
        }
        void* encoder = init();
        EXPECT_NE(encoder, nullptr);
        if (!encoder) return {};
        sampleRate(encoder, 44100);
        channels(encoder, 2);
        EXPECT_GE(params(encoder), 0);
        std::vector<float> pcm(44100 * 3);
        for (std::size_t i = 0; i < pcm.size(); ++i)
            pcm[i] = static_cast<float>(0.2 * std::sin(6.283185307179586 * frequency * i / 44100));
        std::vector<unsigned char> bytes(pcm.size() * 2 + 7200);
        int written = encode(encoder, pcm.data(), pcm.data(), static_cast<int>(pcm.size()),
                bytes.data(), static_cast<int>(bytes.size()));
        EXPECT_GT(written, 0);
        if (written > 0) {
            const int tail = flush(encoder, bytes.data() + written, static_cast<int>(bytes.size()) - written);
            EXPECT_GE(tail, 0);
            written += std::max(0, tail);
        }
        close(encoder);
        const auto path = getTestDataDir().filePath(
                QUuid::createUuid().toString(QUuid::WithoutBraces) + QStringLiteral(".mp3"));
        QFile file(path);
        EXPECT_TRUE(file.open(QIODevice::WriteOnly));
        EXPECT_EQ(file.write(reinterpret_cast<const char*>(bytes.data()), std::max(0, written)), std::max(0, written));
        file.close();
        return Track::newTemporary(QFileInfo(path).canonicalFilePath());
    }

    QString hash(const TrackPointer& track) {
        QFile file(track->getLocation());
        EXPECT_TRUE(file.open(QIODevice::ReadOnly));
        return QString::fromLatin1(QCryptographicHash::hash(
                file.readAll(), QCryptographicHash::Sha256).toHex());
    }

    CopilotLoadOperationPtr operation(const TrackPointer& track, int timeout = 5000) {
        return std::make_shared<CopilotLoadOperation>(
                QUuid::createUuid().toString(QUuid::WithoutBraces), hash(track), timeout);
    }

    OutcomePtr submit(const TrackPointer& track, const CopilotLoadOperationPtr& op) {
        auto outcome = std::make_shared<Outcome>();
        QObject::connect(m_pMixerDeck2, &BaseTrackPlayer::copilotLoadFinished,
                m_pMixerDeck2, [outcome, id = op->id](const QString& receivedId,
                                      const QString& code, const QString& detail) {
            if (receivedId == id) {
                outcome->finished = true;
                outcome->code = code;
                outcome->detail = detail;
            }
        });
        const bool accepted = m_pMixerDeck2->loadCopilot(track, op);
        EXPECT_TRUE(accepted);
        if (!accepted) {
            outcome->finished = true;
            outcome->code = QStringLiteral("REJECTED");
        }
        return outcome;
    }

    bool wait(const OutcomePtr& outcome) {
        QElapsedTimer timer;
        timer.start();
        while (!outcome->finished && timer.elapsed() < 7000) {
            QCoreApplication::processEvents();
            ProcessBuffer();
            if (m_monitorSource) assertSourceUnchanged();
            QTest::qSleep(5);
        }
        QCoreApplication::processEvents();
        return outcome->finished;
    }

    void startSource() {
        m_source = Track::newTemporary(getTestDir().filePath(QStringLiteral("sine-30.wav")));
        loadTrack(m_pMixerDeck1, m_source);
        QCoreApplication::processEvents();
        ControlObject::set(ConfigKey(m_sGroup1, "rate_ratio"), 1.0);
        ControlObject::set(ConfigKey(m_sGroup1, "play"), 1.0);
        for (int i = 0; i < 15; ++i) {
            ProcessBuffer();
            QTest::qSleep(5);
        }
        m_monitorSource = true;
        assertSourceUnchanged();
    }

    void assertSourceUnchanged() {
        EXPECT_EQ(m_pChannel1->getEngineBuffer()->getLoadedTrack(), m_source);
        EXPECT_EQ(ControlObject::get(ConfigKey(m_sGroup1, "play")), 1.0);
        EXPECT_EQ(ControlObject::get(ConfigKey(m_sGroup1, "rate_ratio")), 1.0);
        const auto* buffer = m_pEngineMixer->getMainBuffer();
        double peak = 0;
        for (int i = 0; i < kProcessBufferSize; ++i)
            peak = std::max(peak, std::abs(static_cast<double>(buffer[i])));
        EXPECT_GT(peak, 0.00001) << "El deck activo perdió su señal PCM";
    }

    bool m_monitorSource = false;
    TrackPointer m_source;
};

TEST_F(CopilotEngineTest, LoadsExactSealedMp3PausedWhileSourceRenders) {
    startSource();
    auto track = candidate();
    auto op = operation(track);
    const auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    EXPECT_EQ(result->code, QStringLiteral("LOADED")) << result->detail.toStdString();
    EXPECT_EQ(m_pMixerDeck2->getLoadedTrack(), track);
    EXPECT_EQ(m_pChannel2->getEngineBuffer()->getLoadedTrack(), track);
    EXPECT_EQ(ControlObject::get(ConfigKey(m_sGroup2, "play")), 0.0);
    EXPECT_GT(ControlObject::get(ConfigKey(m_sGroup2, "duration")), 0.0);
    EXPECT_EQ(track->getTitle(), QStringLiteral("test22kMono"));
    EXPECT_TRUE(op->committed.load());
    ProcessBuffer();
    assertSourceUnchanged();
}

TEST_F(CopilotEngineTest, ImportsTaggedArtistFromSealedMp3) {
    startSource();
    auto track = candidate(QStringLiteral("artist.mp3"));
    auto op = operation(track);
    const auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    ASSERT_EQ(result->code, QStringLiteral("LOADED")) << result->detail.toStdString();
    EXPECT_EQ(track->getArtist(), QStringLiteral("Test Artist"));
    EXPECT_EQ(m_pMixerDeck2->getLoadedTrack(), track);
    EXPECT_EQ(ControlObject::get(ConfigKey(m_sGroup2, "play")), 0.0);
    assertSourceUnchanged();
}

TEST_F(CopilotEngineTest, ConcurrentAudioCallbackKeepsSourcePlayingDuringNativeCommit) {
    startSource();
    auto track = candidate();
    auto op = operation(track);
    const auto result = submit(track, op);
    std::atomic<bool> stop{false};
    std::atomic<int> rendered{0};
    std::atomic<int> silentBuffers{0};
    std::atomic<int> changedSource{0};
    std::thread audio([&] {
        while (!stop.load(std::memory_order_acquire)) {
            ProcessBuffer();
            double peak = 0;
            const auto* pcm = m_pEngineMixer->getMainBuffer();
            for (int i = 0; i < kProcessBufferSize; ++i)
                peak = std::max(peak, std::abs(static_cast<double>(pcm[i])));
            if (peak <= 0.00001) ++silentBuffers;
            if (ControlObject::get(ConfigKey(m_sGroup1, "play")) != 1.0 ||
                    ControlObject::get(ConfigKey(m_sGroup1, "rate_ratio")) != 1.0)
                ++changedSource;
            ++rendered;
            QTest::qSleep(5);
        }
    });
    QElapsedTimer timer;
    timer.start();
    while ((!result->finished || rendered.load() < 20) && timer.elapsed() < 7000) {
        QCoreApplication::processEvents();
        QTest::qSleep(5);
    }
    stop.store(true, std::memory_order_release);
    audio.join();
    ASSERT_TRUE(result->finished);
    EXPECT_EQ(result->code, QStringLiteral("LOADED")) << result->detail.toStdString();
    EXPECT_GE(rendered.load(), 20);
    EXPECT_EQ(silentBuffers.load(), 0);
    EXPECT_EQ(changedSource.load(), 0);
    EXPECT_EQ(m_pChannel1->getEngineBuffer()->getLoadedTrack(), m_source);
    EXPECT_EQ(ControlObject::get(ConfigKey(m_sGroup2, "play")), 0.0);
}

TEST_F(CopilotEngineTest, RejectsOccupiedAndPlayingDestinationWithoutReplacingIt) {
    auto existing = Track::newTemporary(getTestDir().filePath(QStringLiteral("sine-30.wav")));
    loadTrack(m_pMixerDeck2, existing);
    QCoreApplication::processEvents();
    auto track = candidate();
    EXPECT_FALSE(m_pMixerDeck2->loadCopilot(track, operation(track)));
    ControlObject::set(ConfigKey(m_sGroup2, "play"), 1.0);
    EXPECT_FALSE(m_pMixerDeck2->loadCopilot(track, operation(track)));
    EXPECT_EQ(m_pChannel2->getEngineBuffer()->getLoadedTrack(), existing);
    EXPECT_EQ(ControlObject::get(ConfigKey(m_sGroup2, "play")), 1.0);
}

TEST_F(CopilotEngineTest, PlayIntentOnEmptyDeckCancelsImmediatelyBeforeCommit) {
    startSource();
    auto track = candidate();
    auto op = operation(track);
    op->validate = [this] {
        // Real PLAY handler rejects playback when empty, but the attempt must
        // still invalidate a pending native operation before its CAS.
        std::thread controller([this] {
            ControlObject::set(ConfigKey(m_sGroup2, "play"), 1.0);
        });
        controller.join();
        return true;
    };
    const auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    EXPECT_NE(result->code, QStringLiteral("LOADED"));
    EXPECT_FALSE(op->committed.load());
    EXPECT_FALSE(m_pMixerDeck2->getLoadedTrack());
    EXPECT_FALSE(m_pChannel2->getEngineBuffer()->getLoadedTrack());
    assertSourceUnchanged();
}

TEST_F(CopilotEngineTest, ManualLoadImmediatelyBeforeCommitWins) {
    auto track = candidate();
    auto manual = Track::newTemporary(getTestDir().filePath(QStringLiteral("sine-30.wav")));
    auto op = operation(track);
    op->validate = [this, manual] {
        m_pMixerDeck2->slotLoadTrack(manual, false);
        return true;
    };
    const auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    EXPECT_NE(result->code, QStringLiteral("LOADED"));
    EXPECT_FALSE(op->committed.load());
    for (int i = 0; i < 400 && m_pChannel2->getEngineBuffer()->getLoadedTrack() != manual; ++i) {
        ProcessBuffer();
        QCoreApplication::processEvents();
        QTest::qSleep(5);
    }
    EXPECT_EQ(m_pMixerDeck2->getLoadedTrack(), manual);
    EXPECT_EQ(m_pChannel2->getEngineBuffer()->getLoadedTrack(), manual);
}

TEST_F(CopilotEngineTest, CancelAtFinalValidationCannotInstallCandidate) {
    auto track = candidate();
    auto op = operation(track);
    op->validate = [weak = std::weak_ptr<CopilotLoadOperation>(op)] {
        auto locked = weak.lock();
        if (!locked) return false;
        locked->cancel();
        return true;
    };
    const auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    EXPECT_NE(result->code, QStringLiteral("LOADED"));
    EXPECT_FALSE(op->committed.load());
    EXPECT_FALSE(m_pChannel2->getEngineBuffer()->getLoadedTrack());
}

TEST_F(CopilotEngineTest, ChangedOriginalAfterSnapshotCannotCommit) {
    auto track = candidate();
    auto op = operation(track);
    op->validate = [track] {
        QFile file(track->getLocation());
        if (!file.open(QIODevice::Append)) return false;
        return file.write("changed") == 7;
    };
    const auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    EXPECT_NE(result->code, QStringLiteral("LOADED"));
    EXPECT_FALSE(op->committed.load());
    EXPECT_FALSE(m_pChannel2->getEngineBuffer()->getLoadedTrack());
}

TEST_F(CopilotEngineTest, WrongHashAndCorruptMp3LeaveDestinationEmpty) {
    auto track = candidate();
    auto op = std::make_shared<CopilotLoadOperation>(QStringLiteral("bad-hash"), QString(64, '0'));
    auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    EXPECT_EQ(result->code, QStringLiteral("FILE_CHANGED"));
    EXPECT_FALSE(m_pChannel2->getEngineBuffer()->getLoadedTrack());
    QFile corrupt(track->getLocation());
    ASSERT_TRUE(corrupt.open(QIODevice::WriteOnly | QIODevice::Truncate));
    corrupt.write("this is not an MP3");
    corrupt.close();
    result = submit(track, operation(track));
    ASSERT_TRUE(wait(result));
    EXPECT_EQ(result->code, QStringLiteral("ERROR"));
    EXPECT_FALSE(m_pChannel2->getEngineBuffer()->getLoadedTrack());
}

TEST_F(CopilotEngineTest, SyncEnabledDestinationIsRejected) {
    ControlObject::set(ConfigKey(m_sGroup2, "sync_enabled"), 1.0);
    auto track = candidate();
    EXPECT_FALSE(m_pMixerDeck2->loadCopilot(track, operation(track)));
    EXPECT_FALSE(m_pChannel2->getEngineBuffer()->getLoadedTrack());
}

TEST_F(CopilotEngineTest, PausedScrubbingControlsRejectNativeLoad) {
    auto track = candidate();
    for (const auto* name : {"rateSearch", "wheel", "jog", "scratch2_enable",
                 "scratch_position_enable"}) {
        SCOPED_TRACE(name);
        const ConfigKey key(m_sGroup2, name);
        ASSERT_NE(ControlObject::getControl(key), nullptr);
        ControlObject::set(key, 1.0);
        EXPECT_NE(ControlObject::get(key), 0.0);
        EXPECT_FALSE(m_pMixerDeck2->canLoadCopilot());
        EXPECT_FALSE(m_pMixerDeck2->loadCopilot(track, operation(track)));
        EXPECT_FALSE(m_pChannel2->getEngineBuffer()->getLoadedTrack());
        ControlObject::set(key, 0.0);
    }
}

TEST_F(CopilotEngineTest, ScrubGestureAtFinalValidationCancelsWithoutResettingIt) {
    auto track = candidate();
    auto op = operation(track);
    op->validate = [this] {
        std::thread controller([this] {
            ControlObject::set(ConfigKey(m_sGroup2, "scratch2_enable"), 1.0);
            ControlObject::set(ConfigKey(m_sGroup2, "scratch2"), 0.5);
        });
        controller.join();
        return true;
    };
    const auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    EXPECT_NE(result->code, QStringLiteral("LOADED"));
    EXPECT_FALSE(op->committed.load());
    EXPECT_FALSE(m_pChannel2->getEngineBuffer()->getLoadedTrack());
    EXPECT_DOUBLE_EQ(ControlObject::get(ConfigKey(m_sGroup2, "scratch2_enable")), 1.0);
    EXPECT_DOUBLE_EQ(ControlObject::get(ConfigKey(m_sGroup2, "scratch2")), 0.5);
}

TEST_F(CopilotEngineTest, ReleasedSearchButtonStillInvalidatesAuthorizationBeforeCommit) {
    for (const auto* name : {"fwd", "back"}) {
        SCOPED_TRACE(name);
        auto track = candidate();
        auto op = operation(track);
        op->validate = [this, name] {
            std::thread controller([this, name] {
                const ConfigKey key(m_sGroup2, name);
                ControlObject::set(key, 1.0);
                ControlObject::set(key, 0.0);
            });
            controller.join();
            return true;
        };
        const auto result = submit(track, op);
        ASSERT_TRUE(wait(result));
        // Merely rechecking current rateSearch=0 cannot detect this gesture.
        EXPECT_DOUBLE_EQ(ControlObject::get(ConfigKey(m_sGroup2, "rateSearch")), 0.0);
        EXPECT_FALSE(op->committed.load());
        EXPECT_NE(result->code, QStringLiteral("LOADED"));
        EXPECT_FALSE(m_pChannel2->getEngineBuffer()->getLoadedTrack());
    }
}

TEST_F(CopilotEngineTest, OldJogFilterCannotStartAudioWhenEmptyDeckReceivesNativeTrack) {
    QTest::qSleep(510); // Mixxx reserves the first 500 ms for unreplace/double-eject.
    auto previous = Track::newTemporary(getTestDir().filePath(QStringLiteral("sine-30.wav")));
    loadTrack(m_pMixerDeck2, previous);
    QCoreApplication::processEvents();
    ControlObject::set(ConfigKey(m_sGroup2, "jog"), 1.0);
    ProcessBuffer();
    ASSERT_DOUBLE_EQ(ControlObject::get(ConfigKey(m_sGroup2, "jog")), 0.0);
    ASSERT_DOUBLE_EQ(ControlObject::get(ConfigKey(m_sGroup2, "play")), 0.0);
    m_pMixerDeck2->slotEjectTrack(1.0);
    for (int i = 0; i < 50; ++i) {
        ProcessBuffer();
        QCoreApplication::processEvents();
        QTest::qSleep(5);
    }
    auto track = toneCandidate(2200.0);
    ASSERT_TRUE(track);
    auto op = operation(track);
    if (!m_pMixerDeck2->canLoadCopilot()) {
        // Rejecting until the old gesture has fully settled is safe too.
        EXPECT_FALSE(m_pMixerDeck2->loadCopilot(track, op));
        EXPECT_FALSE(m_pChannel2->getEngineBuffer()->getLoadedTrack());
        return;
    }
    auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    ASSERT_EQ(result->code, QStringLiteral("LOADED"));
    for (int i = 0; i < 20; ++i) {
        ProcessBuffer();
        const auto* pcm = m_pEngineMixer->getMainBuffer();
        double peak = 0;
        for (int sample = 0; sample < kProcessBufferSize; ++sample)
            peak = std::max(peak, std::abs(static_cast<double>(pcm[sample])));
        EXPECT_LE(peak, 0.00001) << "El filtro jog anterior produjo audio con PLAY=0";
        EXPECT_DOUBLE_EQ(ControlObject::get(ConfigKey(m_sGroup2, "play")), 0.0);
        QTest::qSleep(5);
    }
}

TEST_F(CopilotEngineTest, PostCommitScratchAndSlipIntentsAreNotResetByInitialization) {
    auto track = candidate();
    auto op = operation(track);
    ControlProxy loadedControl(m_sGroup2, QStringLiteral("track_loaded"));
    ASSERT_TRUE(loadedControl.connectValueChanged(m_pMixerDeck2,
            [this](double loaded) {
        if (!loaded) return;
        ControlObject::set(ConfigKey(m_sGroup2, "scratch_position_enable"), 1.0);
        ControlObject::set(ConfigKey(m_sGroup2, "slip_enabled"), 1.0);
    }, Qt::DirectConnection));
    const auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    EXPECT_TRUE(op->committed.load());
    EXPECT_EQ(result->code, QStringLiteral("STATE_CHANGED"));
    EXPECT_DOUBLE_EQ(ControlObject::get(ConfigKey(m_sGroup2, "scratch_position_enable")), 1.0);
    EXPECT_DOUBLE_EQ(ControlObject::get(ConfigKey(m_sGroup2, "slip_enabled")), 1.0);
}

TEST_F(CopilotEngineTest, ManualSeekAfterCommitIsNotReplacedByInitialLoadSeek) {
    auto track = candidate();
    auto op = operation(track);
    // A fresh playposition potmeter starts at 0.5. Request a different value
    // so the ordinary Mixxx no-op filter actually dispatches the manual seek.
    ASSERT_NE(ControlObject::get(ConfigKey(m_sGroup2, "playposition")), 0.6);
    ControlProxy loadedControl(m_sGroup2, QStringLiteral("track_loaded"));
    ASSERT_TRUE(loadedControl.connectValueChanged(m_pMixerDeck2,
            [this](double loaded) {
        if (loaded) ControlObject::set(ConfigKey(m_sGroup2, "playposition"), 0.6);
    }, Qt::DirectConnection));
    const auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    EXPECT_TRUE(op->committed.load());
    EXPECT_EQ(result->code, QStringLiteral("STATE_CHANGED"));
    for (int i = 0; i < 5; ++i) ProcessBuffer();
    auto* engine = m_pChannel2->getEngineBuffer();
    ASSERT_TRUE(engine->getExactPlayPos().isValid());
    ASSERT_GT(engine->getTrackEndPosition().value(), 0.0);
    EXPECT_NEAR(engine->getExactPlayPos().value() /
                    engine->getTrackEndPosition().value(), 0.6, 0.002);
    // The public playposition control is throttled to 15 Hz; the engine's
    // visual position above is updated on every audio callback.
    for (int i = 0; i < 20; ++i) ProcessBuffer();
    EXPECT_NEAR(ControlObject::get(ConfigKey(m_sGroup2, "playposition")), 0.6, 0.002);
    EXPECT_DOUBLE_EQ(ControlObject::get(ConfigKey(m_sGroup2, "play")), 0.0);
}

TEST_F(CopilotEngineTest, NativeLoadDoesNotApplyGainOrTempoPreferenceResets) {
    config()->set(ConfigKey("[Mixer Profile]", "GainAutoReset"), ConfigValue(true));
    config()->set(ConfigKey("[Mixer Profile]", "EqAutoReset"), ConfigValue(true));
    config()->set(ConfigKey("[Controls]", "SpeedAutoReset"),
            ConfigValue(BaseTrackPlayer::RESET_PITCH_AND_SPEED));
    ControlObject::set(ConfigKey(m_sGroup2, "pregain"), 0.75);
    ControlObject::set(ConfigKey(m_sGroup2, "rate_ratio"), 1.03);
    ControlObject::set(ConfigKey(m_sGroup2, "pitch_adjust"), 0.2);
    auto track = candidate();
    auto result = submit(track, operation(track));
    ASSERT_TRUE(wait(result));
    EXPECT_EQ(result->code, QStringLiteral("LOADED"));
    EXPECT_DOUBLE_EQ(ControlObject::get(ConfigKey(m_sGroup2, "pregain")), 0.75);
    EXPECT_DOUBLE_EQ(ControlObject::get(ConfigKey(m_sGroup2, "rate_ratio")), 1.03);
    EXPECT_DOUBLE_EQ(ControlObject::get(ConfigKey(m_sGroup2, "pitch_adjust")), 0.2);
}

TEST_F(CopilotEngineTest, EjectThenNativeLoadCannotReusePreviousMp3Chunks) {
    QTest::qSleep(510);
    auto first = toneCandidate(220.0);
    ASSERT_TRUE(first);
    auto result = submit(first, operation(first));
    ASSERT_TRUE(wait(result));
    ASSERT_EQ(result->code, QStringLiteral("LOADED"));
    ControlObject::set(ConfigKey(m_sGroup2, "play"), 1.0);
    for (int i = 0; i < 25; ++i) { ProcessBuffer(); QTest::qSleep(5); }
    ControlObject::set(ConfigKey(m_sGroup2, "play"), 0.0);
    m_pMixerDeck2->slotEjectTrack(1.0);
    for (int i = 0; i < 400 && !m_pMixerDeck2->canLoadCopilot(); ++i) {
        ProcessBuffer(); QCoreApplication::processEvents(); QTest::qSleep(5);
    }
    ASSERT_TRUE(m_pMixerDeck2->canLoadCopilot());
    auto second = toneCandidate(2200.0);
    ASSERT_TRUE(second);
    result = submit(second, operation(second));
    ASSERT_TRUE(wait(result));
    ASSERT_EQ(result->code, QStringLiteral("LOADED"));
    ControlObject::set(ConfigKey(m_sGroup2, "play"), 1.0);
    for (int i = 0; i < 25; ++i) { ProcessBuffer(); QTest::qSleep(5); }
    const auto* pcm = m_pEngineMixer->getMainBuffer();
    int crossings = 0;
    double peak = 0;
    for (int i = 2; i < kProcessBufferSize; i += 2) {
        if ((pcm[i] >= 0) != (pcm[i - 2] >= 0)) ++crossings;
        peak = std::max(peak, std::abs(static_cast<double>(pcm[i])));
    }
    EXPECT_GT(peak, 0.00001);
    // ~51 crossings for 2200 Hz, ~5 for the old 220 Hz bytes at 44.1 kHz.
    EXPECT_GT(crossings, 30) << "La segunda carga reutilizó audio del MP3 anterior";
    EXPECT_EQ(m_pChannel2->getEngineBuffer()->getLoadedTrack(), second);
}

TEST_F(CopilotEngineTest, PostCommitPlayFromControllerIsNeverStoppedToFakeSuccess) {
    auto track = candidate();
    auto op = operation(track);
    QObject::connect(m_pMixerDeck2, &BaseTrackPlayer::loadingTrack, m_pMixerDeck2,
            [this, track](TrackPointer loaded, TrackPointer) {
        if (loaded != track) return;
        std::thread controller([this] {
            ControlObject::set(ConfigKey(m_sGroup2, "play"), 1.0);
        });
        controller.join();
    }, Qt::DirectConnection);
    const auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    EXPECT_TRUE(op->committed.load());
    EXPECT_EQ(result->code, QStringLiteral("STATE_CHANGED"));
    EXPECT_EQ(ControlObject::get(ConfigKey(m_sGroup2, "play")), 1.0);
}

TEST_F(CopilotEngineTest, RejectedEjectAfterManualPlayCannotLeaveNativeAudioGateClosed) {
    QTest::qSleep(510);
    auto track = toneCandidate(2200.0);
    ASSERT_TRUE(track);
    auto op = operation(track);
    QObject::connect(m_pMixerDeck2, &BaseTrackPlayer::newTrackLoaded, m_pMixerDeck2,
            [this, track](TrackPointer loaded) {
        if (loaded != track) return;
        ControlObject::set(ConfigKey(m_sGroup2, "play"), 1.0);
        // Ordinary Mixxx rejects this eject while playing. Deferring it must
        // not leave the fully installed track behind a permanent loading gate.
        m_pMixerDeck2->slotEjectTrack(1.0);
    }, Qt::DirectConnection);
    const auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    EXPECT_EQ(result->code, QStringLiteral("STATE_CHANGED"));
    EXPECT_EQ(m_pChannel2->getEngineBuffer()->getLoadedTrack(), track);
    EXPECT_EQ(ControlObject::get(ConfigKey(m_sGroup2, "play")), 1.0);
    for (int i = 0; i < 20; ++i) { ProcessBuffer(); QTest::qSleep(5); }
    const auto* pcm = m_pEngineMixer->getMainBuffer();
    double peak = 0;
    for (int i = 0; i < kProcessBufferSize; ++i)
        peak = std::max(peak, std::abs(static_cast<double>(pcm[i])));
    EXPECT_GT(peak, 0.00001);
}

TEST_F(CopilotEngineTest, ReentrantManualLoadFromLoadedNotificationIsNeverOverwritten) {
    auto track = candidate();
    auto manual = Track::newTemporary(getTestDir().filePath(QStringLiteral("sine-30.wav")));
    auto op = operation(track);
    QObject::connect(m_pMixerDeck2, &BaseTrackPlayer::loadingTrack, m_pMixerDeck2,
            [this, track, manual](TrackPointer loaded, TrackPointer) {
        if (loaded == track) m_pMixerDeck2->slotLoadTrack(manual, false);
    }, Qt::DirectConnection);
    const auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    EXPECT_NE(result->code, QStringLiteral("LOADED"));
    for (int i = 0; i < 400 && m_pChannel2->getEngineBuffer()->getLoadedTrack() != manual; ++i) {
        ProcessBuffer();
        QCoreApplication::processEvents();
        QTest::qSleep(5);
    }
    EXPECT_EQ(m_pMixerDeck2->getLoadedTrack(), manual);
    EXPECT_EQ(m_pChannel2->getEngineBuffer()->getLoadedTrack(), manual);
}

TEST_F(CopilotEngineTest, ReentrantEjectFromTrackLoadedControlCannotDeadlockOrRestoreTrack) {
    QTest::qSleep(510);
    auto track = candidate();
    auto op = operation(track);
    ControlProxy loadedControl(m_sGroup2, QStringLiteral("track_loaded"));
    ASSERT_TRUE(loadedControl.connectValueChanged(m_pMixerDeck2,
            [this](double loaded) {
        if (loaded) m_pMixerDeck2->slotEjectTrack(1.0);
    }, Qt::DirectConnection));
    const auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    EXPECT_TRUE(op->committed.load());
    EXPECT_EQ(result->code, QStringLiteral("STATE_CHANGED"));
    EXPECT_FALSE(m_pMixerDeck2->getLoadedTrack());
    EXPECT_FALSE(m_pChannel2->getEngineBuffer()->getLoadedTrack());
    EXPECT_DOUBLE_EQ(ControlObject::get(ConfigKey(m_sGroup2, "play")), 0.0);
}

TEST_F(CopilotEngineTest, ReentrantEjectFromNewTrackLoadedCannotDereferenceRemovedTrack) {
    QTest::qSleep(510);
    auto track = candidate();
    auto op = operation(track);
    QObject::connect(m_pMixerDeck2, &BaseTrackPlayer::newTrackLoaded, m_pMixerDeck2,
            [this, track](TrackPointer loaded) {
        if (loaded == track) m_pMixerDeck2->slotEjectTrack(1.0);
    }, Qt::DirectConnection);
    const auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    EXPECT_TRUE(op->committed.load());
    EXPECT_EQ(result->code, QStringLiteral("STATE_CHANGED"));
    EXPECT_FALSE(m_pMixerDeck2->getLoadedTrack());
    EXPECT_FALSE(m_pChannel2->getEngineBuffer()->getLoadedTrack());
}

TEST_F(CopilotEngineTest, ReentrantEjectFromCueInitializationDoesNotUseClearedCueTrack) {
    QTest::qSleep(510);
    auto track = candidate();
    track->createAndAddCue(mixxx::CueType::Intro, Cue::kNoHotCue,
            mixxx::audio::kStartFramePos, mixxx::audio::kInvalidFramePos);
    auto op = operation(track);
    ControlProxy introControl(m_sGroup2, QStringLiteral("intro_start_enabled"));
    auto acted = std::make_shared<bool>(false);
    ASSERT_TRUE(introControl.connectValueChanged(m_pMixerDeck2,
            [this, acted](double) {
        if (*acted) return;
        *acted = true;
        m_pMixerDeck2->slotEjectTrack(1.0);
    }, Qt::DirectConnection));
    const auto result = submit(track, op);
    ASSERT_TRUE(wait(result));
    EXPECT_TRUE(*acted);
    EXPECT_TRUE(op->committed.load());
    EXPECT_EQ(result->code, QStringLiteral("STATE_CHANGED"));
    // Allow a deliberately deferred user action to complete in the GUI queue.
    QCoreApplication::processEvents();
    EXPECT_FALSE(m_pMixerDeck2->getLoadedTrack());
    EXPECT_FALSE(m_pChannel2->getEngineBuffer()->getLoadedTrack());
}

TEST(CopilotOperationTest, CommittedOperationCannotReplayAndCancelCannotRollback) {
    auto op = std::make_shared<CopilotLoadOperation>(QStringLiteral("once"), QString(64, '0'));
    ASSERT_TRUE(op->tryCommit());
    EXPECT_FALSE(op->tryCommit());
    op->cancel();
    EXPECT_TRUE(op->committed.load());
    EXPECT_FALSE(op->untouchedAfterCommit());
    EXPECT_FALSE(op->tryCommit());
}

TEST(CopilotOperationTest, InternalScopeNeverHidesExplicitUserIntervention) {
    auto op = std::make_shared<CopilotLoadOperation>(QStringLiteral("thread"), QString(64, '0'));
    {
        copilot::InternalChange own;
        copilot::intervene();
        EXPECT_FALSE(op->pending()); // Reentrant manual action on the GUI thread.
        op = std::make_shared<CopilotLoadOperation>(QStringLiteral("controller"), QString(64, '0'));
        EXPECT_TRUE(op->pending());
        std::thread controller([] { copilot::intervene(); });
        controller.join();
        EXPECT_FALSE(op->pending());
    }
    EXPECT_FALSE(op->tryCommit());
}

TEST(CopilotRotaryTest, ZeroOutputDoesNotHideOpposingValuesStillInFilter) {
    Rotary filter;
    filter.setFilterLength(25);
    EXPECT_TRUE(filter.isSettled());
    filter.filter(1.0);
    EXPECT_DOUBLE_EQ(filter.filter(-1.0), 0.0);
    EXPECT_FALSE(filter.isSettled());
    for (int i = 0; i < 25; ++i) filter.filter(0.0);
    EXPECT_TRUE(filter.isSettled());
}
