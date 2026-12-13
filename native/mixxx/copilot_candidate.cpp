#include "copilot_candidate.h"

#include <QCryptographicHash>
#include <QFile>
#include <QFileInfo>
#include <QRegularExpression>
#include <array>
#include <cerrno>
#include <fcntl.h>
#include <linux/memfd.h>
#include <sys/syscall.h>
#include <unistd.h>

#include "sources/soundsourceproxy.h"
#include "track/track.h"

namespace {
constexpr off_t kMaximumBytes = 64 * 1024 * 1024;
bool sameFile(const struct stat& a, const struct stat& b) {
    return S_ISREG(b.st_mode) && a.st_dev == b.st_dev && a.st_ino == b.st_ino &&
            a.st_size == b.st_size && a.st_mtim.tv_sec == b.st_mtim.tv_sec &&
            a.st_mtim.tv_nsec == b.st_mtim.tv_nsec && a.st_ctim.tv_sec == b.st_ctim.tv_sec &&
            a.st_ctim.tv_nsec == b.st_ctim.tv_nsec;
}
struct Descriptor {
    int fd;
    ~Descriptor() { if (fd >= 0) ::close(fd); }
};
}

CopilotFileSnapshot::~CopilotFileSnapshot() {
    if (m_fd >= 0) ::close(m_fd);
}

QUrl CopilotFileSnapshot::decoderUrl() const {
    return QUrl::fromLocalFile(QStringLiteral("/proc/self/fd/%1").arg(m_fd));
}

bool CopilotFileSnapshot::stillMatchesOriginal() const {
    struct stat current{};
    const auto path = QFile::encodeName(m_path);
    return ::lstat(path.constData(), &current) == 0 && sameFile(m_original, current) &&
            QFileInfo(m_path).canonicalFilePath() == m_path;
}

std::shared_ptr<CopilotFileSnapshot> CopilotFileSnapshot::create(const QString& path,
        const QString& expectedHash, const std::function<bool()>& cancelled,
        QString* code, QString* detail) {
    const auto fail = [&](const QString& c, const QString& d) {
        *code = c; *detail = d;
        return std::shared_ptr<CopilotFileSnapshot>();
    };
    if (!QRegularExpression(QStringLiteral("^[0-9a-f]{64}$")).match(expectedHash).hasMatch())
        return fail("FILE_CHANGED", "Falta el SHA-256 del MP3 importado.");
    const QFileInfo info(path);
    if (!info.isAbsolute() || info.canonicalFilePath() != path ||
            info.suffix().compare("mp3", Qt::CaseInsensitive) != 0)
        return fail("FILE_NOT_FOUND", "Se requiere una ruta MP3 canónica existente.");
    Descriptor original{::open(QFile::encodeName(path).constData(),
            O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)};
    if (original.fd < 0)
        return fail("FILE_NOT_FOUND", "No se pudo abrir el MP3 para lectura.");
    auto snapshot = std::shared_ptr<CopilotFileSnapshot>(new CopilotFileSnapshot());
    snapshot->m_path = path;
    if (::fstat(original.fd, &snapshot->m_original) != 0 ||
            !S_ISREG(snapshot->m_original.st_mode) || snapshot->m_original.st_size <= 0 ||
            snapshot->m_original.st_size > kMaximumBytes)
        return fail("ERROR", "El MP3 debe ser un archivo regular de hasta 64 MiB.");
    snapshot->m_fd = static_cast<int>(::syscall(SYS_memfd_create,
            "dj-copilot-verified-mp3", MFD_CLOEXEC | MFD_ALLOW_SEALING));
    if (snapshot->m_fd < 0)
        return fail("ERROR", "No se pudo crear una copia inmutable privada del MP3.");
    QCryptographicHash hasher(QCryptographicHash::Sha256);
    std::array<char, 65536> bytes{};
    off_t copied = 0;
    for (;;) {
        if (cancelled()) return fail("CANCELLED", "Carga cancelada antes de abrir el candidato.");
        const auto count = ::read(original.fd, bytes.data(), bytes.size());
        if (count < 0 && errno == EINTR) continue;
        if (count < 0) return fail("ERROR", "No se pudo leer el MP3 completo.");
        if (count == 0) break;
        copied += count;
        if (copied > kMaximumBytes || copied > snapshot->m_original.st_size)
            return fail("FILE_CHANGED", "El MP3 cambió mientras se verificaban sus bytes.");
        hasher.addData(QByteArrayView(bytes.data(), count));
        ssize_t written = 0;
        while (written < count) {
            const auto n = ::write(snapshot->m_fd, bytes.data() + written, count - written);
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0) return fail("ERROR", "No se pudo conservar la copia verificada del MP3.");
            written += n;
        }
    }
    struct stat after{};
    snapshot->m_hash = QString::fromLatin1(hasher.result().toHex());
    if (copied != snapshot->m_original.st_size ||
            ::fstat(original.fd, &after) != 0 || !sameFile(snapshot->m_original, after) ||
            !snapshot->stillMatchesOriginal() || snapshot->m_hash != expectedHash)
        return fail("FILE_CHANGED", "El archivo ya no coincide con el MP3 importado.");
    const int seals = F_SEAL_WRITE | F_SEAL_GROW | F_SEAL_SHRINK | F_SEAL_SEAL;
    if (::fcntl(snapshot->m_fd, F_ADD_SEALS, seals) != 0 ||
            (::fcntl(snapshot->m_fd, F_GET_SEALS) & seals) != seals)
        return fail("ERROR", "No se pudo impedir la modificación del candidato.");
    return snapshot;
}

CopilotCandidate prepareCopilotCandidate(TrackPointer track, const QString& expectedHash,
        const std::function<bool()>& cancelled, QString* code, QString* detail) {
    CopilotCandidate candidate;
    if (!track) { *code = "ERROR"; *detail = "No hay una pista candidata."; return candidate; }
    candidate.snapshot = CopilotFileSnapshot::create(
            track->getLocation(), expectedHash, cancelled, code, detail);
    if (!candidate.snapshot) return candidate;
    // The Track keeps the original canonical location; decoder and tag reader use
    // only sealed bytes. Normal Mixxx loads keep their existing constructor/path.
    SoundSourceProxy proxy(track, candidate.snapshot->decoderUrl(), QStringLiteral("mp3"));
    proxy.updateTrackFromSource(SoundSourceProxy::UpdateTrackFromSourceMode::Once,
            SyncTrackMetadataParams{});
    mixxx::AudioSource::OpenParams params;
    params.setChannelCount(mixxx::audio::ChannelCount::stereo());
    candidate.source = proxy.openAudioSource(params);
    if (!candidate.source || candidate.source->frameIndexRange().empty() ||
            !candidate.source->verifyReadable()) {
        if (candidate.source) candidate.source->close();
        candidate.source.reset();
        *code = "ERROR"; *detail = "Mixxx no pudo decodificar el MP3 verificado.";
    } else if (cancelled() || !candidate.snapshot->stillMatchesOriginal()) {
        candidate.source->close(); candidate.source.reset();
        *code = cancelled() ? "CANCELLED" : "FILE_CHANGED";
        *detail = "El candidato fue cancelado o el archivo original cambió.";
    }
    return candidate;
}
