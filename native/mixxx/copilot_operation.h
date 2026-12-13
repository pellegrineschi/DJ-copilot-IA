#pragma once

#include <QString>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <vector>

// A single conservative epoch covers all decks. Native operations only write
// an EMPTY destination, but intervention on either deck invalidates the plan.
// Control callbacks do one lock-free increment; no allocation or disk access.
namespace copilot {
inline std::atomic<std::uint64_t> interventionEpoch{0};
static_assert(std::atomic<std::uint64_t>::is_always_lock_free);
inline thread_local unsigned internalChangeDepth = 0;
class InternalChange final {
  public:
    InternalChange() { ++internalChangeDepth; }
    ~InternalChange() { --internalChangeDepth; }
    InternalChange(const InternalChange&) = delete;
    InternalChange& operator=(const InternalChange&) = delete;
};

// A real control request can be reentrant inside a native notification. Keep
// its ordinary behavior and do not accidentally tag it as initialization.
class ExternalChange final {
  public:
    explicit ExternalChange(bool external = true)
            : m_external(external), m_depth(internalChangeDepth) {
        if (m_external) internalChangeDepth = 0;
    }
    ~ExternalChange() { if (m_external) internalChangeDepth = m_depth; }
  private:
    bool m_external;
    unsigned m_depth;
};

// Only structural actions on the destination are serialized until all native
// EngineControls are coherent. The callback runs on GUI, never on audio.
class PublicationScope;
inline thread_local PublicationScope* publication = nullptr;
class PublicationScope final {
  public:
    explicit PublicationScope(const void* target)
            : m_target(target), m_previous(publication) { publication = this; }
    ~PublicationScope() { finish(); }
    bool matches(const void* target) const { return m_target == target; }
    void defer(std::function<void()> action) { m_actions.push_back(std::move(action)); }
    void finish() {
        if (m_finished) return;
        m_finished = true;
        publication = m_previous;
        ExternalChange userAction;
        for (auto& action : m_actions) action();
        m_actions.clear();
    }
  private:
    const void* m_target;
    PublicationScope* m_previous;
    bool m_finished = false;
    std::vector<std::function<void()>> m_actions;
};
inline bool publishing(const void* target) {
    return publication && publication->matches(target);
}
inline void deferStructural(std::function<void()> action) {
    publication->defer(std::move(action));
}

inline bool watchedControl(const QString& group, const QString& item) {
    if (group == QStringLiteral("[AutoDJ]") && item == QStringLiteral("enabled")) return true;
    if (group == QStringLiteral("[Playlist]") &&
            item == QStringLiteral("LoadSelectedIntoFirstStopped")) return true;
    if (group != QStringLiteral("[Channel1]") && group != QStringLiteral("[Channel2]")) return false;
    return item == QStringLiteral("fwd") || item == QStringLiteral("back") ||
            item == QStringLiteral("eject") || item == QStringLiteral("LoadSelectedTrack") ||
            item == QStringLiteral("LoadSelectedTrackAndPlay") ||
            item == QStringLiteral("CloneFromDeck") || item == QStringLiteral("CloneFromSampler") ||
            item == QStringLiteral("LoadTrackFromDeck") || item == QStringLiteral("LoadTrackFromSampler") ||
            item == QStringLiteral("play") || item == QStringLiteral("playposition") ||
            item == QStringLiteral("bpm") || item == QStringLiteral("rate") ||
            item == QStringLiteral("rateRange") || item == QStringLiteral("rateSearch") ||
            item.startsWith(QStringLiteral("rate_")) || item == QStringLiteral("wheel") ||
            item == QStringLiteral("jog") || item.startsWith(QStringLiteral("scratch")) ||
            item.startsWith(QStringLiteral("sync_")) || item.startsWith(QStringLiteral("beatsync")) ||
            item.startsWith(QStringLiteral("beatjump")) || item.startsWith(QStringLiteral("cue")) ||
            item.startsWith(QStringLiteral("hotcue")) || item.startsWith(QStringLiteral("vinylcontrol")) ||
            item == QStringLiteral("passthrough") || item == QStringLiteral("slip_enabled") ||
            item == QStringLiteral("reverse") || item == QStringLiteral("reverseroll");
}

inline bool internalChange() { return internalChangeDepth != 0; }
inline void intervene() {
    // Intentional user actions must invalidate even if a direct callback is
    // reentrant inside a native notification on the same GUI thread.
    interventionEpoch.fetch_add(2, std::memory_order_acq_rel);
}
} // namespace copilot

struct CopilotLoadOperation final {
    using Clock = std::chrono::steady_clock;
    const QString id;
    const QString expectedHash;
    const Clock::time_point deadline;
    const std::uint64_t epoch;
    // Called only on the GUI thread immediately before the irreversible CAS.
    // The owner can recheck its session, authorization and exact track context.
    std::function<bool()> validate;
    std::function<void(const QString&)> progress;

    CopilotLoadOperation(QString operationId, QString hash, int timeoutMs = 10000,
            std::optional<std::uint64_t> expectedEpoch = std::nullopt)
            : id(std::move(operationId)), expectedHash(std::move(hash)),
              deadline(Clock::now() + std::chrono::milliseconds(timeoutMs)),
              epoch(expectedEpoch ? *expectedEpoch
                                  : copilot::interventionEpoch.fetch_add(2, std::memory_order_acq_rel) + 2) {}

    bool expired() const { return Clock::now() >= deadline; }
    bool pending() const {
        return !cancelled.load(std::memory_order_acquire) && !expired() &&
                copilot::interventionEpoch.load(std::memory_order_acquire) == epoch;
    }
    void cancel() {
        cancelled.store(true, std::memory_order_release);
        // Also races atomically against tryCommit. This is never a rollback.
        copilot::interventionEpoch.fetch_add(2, std::memory_order_acq_rel);
    }
    bool tryCommit() {
        if (!pending()) return false;
        auto expected = epoch;
        const bool accepted = copilot::interventionEpoch.compare_exchange_strong(
                expected, epoch + 1, std::memory_order_acq_rel);
        if (accepted) committed.store(true, std::memory_order_release);
        return accepted;
    }
    bool untouchedAfterCommit() const {
        return committed.load(std::memory_order_acquire) &&
                !cancelled.load(std::memory_order_acquire) &&
                copilot::interventionEpoch.load(std::memory_order_acquire) == epoch + 1;
    }
    std::atomic<bool> cancelled{false};
    std::atomic<bool> committed{false};
};

using CopilotLoadOperationPtr = std::shared_ptr<CopilotLoadOperation>;
