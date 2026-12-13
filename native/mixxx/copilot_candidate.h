#pragma once

#include <QString>
#include <QUrl>
#include <functional>
#include <memory>
#include <sys/stat.h>

#include "sources/audiosource.h"
#include "track/track_decl.h"

// Immutable MP3 bytes: a bounded Linux memfd sealed before any decoder opens it.
// Only constructed/read on a worker. No disk access belongs in an audio callback.
class CopilotFileSnapshot final {
  public:
    ~CopilotFileSnapshot();
    CopilotFileSnapshot(const CopilotFileSnapshot&) = delete;
    CopilotFileSnapshot& operator=(const CopilotFileSnapshot&) = delete;
    static std::shared_ptr<CopilotFileSnapshot> create(const QString& path,
            const QString& expectedHash, const std::function<bool()>& cancelled,
            QString* code, QString* detail);
    bool stillMatchesOriginal() const;
    QUrl decoderUrl() const;
    QString hash() const { return m_hash; }
    QString path() const { return m_path; }

  private:
    CopilotFileSnapshot() = default;
    int m_fd = -1;
    QString m_path, m_hash;
    struct stat m_original{};
};

struct CopilotCandidate {
    mixxx::AudioSourcePointer source;
    std::shared_ptr<CopilotFileSnapshot> snapshot;
};

CopilotCandidate prepareCopilotCandidate(TrackPointer track, const QString& expectedHash,
        const std::function<bool()>& cancelled, QString* code, QString* detail);
