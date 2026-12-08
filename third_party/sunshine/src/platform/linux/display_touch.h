#pragma once

#include "../../../../../components/managed-display/input_protocol.h"
#include <cerrno>
#include <endian.h>
#include <mutex>
#include <poll.h>
#include <chrono>
#include <sys/socket.h>
#include <unistd.h>

namespace capture {
  // The channel is private to one managed application, including across stream resumes.
  class display_touch_t {
  public:
    explicit display_touch_t(int fd): fd_(fd) {}
    ~display_touch_t() { close(fd_); }
    // Complete the worker's startup handshake before publishing its launch identity.
    // Waiting for the seat allows slow applications to map their first window later.
    bool wait_created() {
      const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
      pollfd pfd {fd_, POLLIN, 0};
      do {
        const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - std::chrono::steady_clock::now()).count();
        if (left <= 0) return false;
        const int result = poll(&pfd, 1, static_cast<int>(left));
        if (result < 0 && errno == EINTR) continue;
        if (result <= 0 || (pfd.revents & (POLLHUP | POLLERR | POLLNVAL))) return false;
        refresh();
        return created_;
      } while (true);
    }
    // Only the owner of this launch may acknowledge its physical output teardown.
    // Timeout keeps the socket usable so the same application can retry safely.
    bool prepare_stop(std::chrono::milliseconds timeout = std::chrono::seconds(12)) {
      std::lock_guard guard(lock_);
      const uint64_t request = ++stop_serial_;
      const sk_display_packet command {htole32(SK_DISPLAY_INPUT_MAGIC), SK_DISPLAY_INPUT_VERSION,
        SK_DISPLAY_PREPARE_STOP, 0, htole64(request), 0, 0, 0};
      if (::send(fd_, &command, sizeof(command), MSG_NOSIGNAL | MSG_DONTWAIT) != sizeof(command)) {
        return false;
      }
      const auto deadline = std::chrono::steady_clock::now() + timeout;
      for (;;) {
        const auto left = std::chrono::ceil<std::chrono::milliseconds>(deadline - std::chrono::steady_clock::now());
        if (left.count() <= 0) return false;
        pollfd pfd {fd_, POLLIN, 0};
        const int result = poll(&pfd, 1, static_cast<int>(left.count()));
        if (result < 0 && errno == EINTR) continue;
        if (result <= 0 || !(pfd.revents & POLLIN)) return false;
        sk_display_packet packet {};
        const auto n = recv(fd_, &packet, sizeof(packet), MSG_DONTWAIT | MSG_TRUNC);
        if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
        if (!receive_state(packet, n)) return false;
        if (le64toh(packet.generation) != request) continue;
        if (packet.op == SK_DISPLAY_OUTPUT_OFF) return true;
        if (packet.op == SK_DISPLAY_OUTPUT_ERROR) return false;
      }
    }
    bool supported() {
      std::lock_guard guard(lock_);
      refresh();
      return created_;
    }
    void cancel() {
      std::lock_guard guard(lock_);
      if (generation_ && refresh()) send(SK_DISPLAY_CANCEL_ALL);
      active_ = false;
    }
    void event(sk_display_op op, uint32_t id, uint16_t x, uint16_t y) {
      std::lock_guard guard(lock_);
      if (!refresh()) return;
      if (!active_) {
        if (op == SK_DISPLAY_MOVE || op == SK_DISPLAY_UP) return;
        ++generation_;
        if (!send(SK_DISPLAY_BEGIN)) return;
        active_ = true;
      }
      if (send(op, id, x, y)) send(SK_DISPLAY_FRAME);
    }
  private:
    bool refresh() {
      sk_display_packet packet {};
      for (;;) {
        auto n = recv(fd_, &packet, sizeof(packet), MSG_DONTWAIT | MSG_TRUNC);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) return ready_;
        if (!receive_state(packet, n)) return false;
      }
    }
    bool receive_state(const sk_display_packet &packet, ssize_t size) {
      if (size != sizeof(packet) || le32toh(packet.magic) != SK_DISPLAY_INPUT_MAGIC ||
          packet.version != SK_DISPLAY_INPUT_VERSION || packet.reserved != 0) {
        created_ = ready_ = active_ = false;
        return false;
      }
      switch (packet.op) {
        case SK_DISPLAY_CREATED:
          created_ = true;
          return true;
        case SK_DISPLAY_READY:
        case SK_DISPLAY_UNAVAILABLE:
          ready_ = created_ && packet.op == SK_DISPLAY_READY;
          active_ = false;
          return true;
        case SK_DISPLAY_OUTPUT_OFF:
        case SK_DISPLAY_OUTPUT_ERROR:
          // Delayed acknowledgements after a timeout do not change input readiness.
          return true;
        default:
          created_ = ready_ = active_ = false;
          return false;
      }
    }
    bool send(sk_display_op op, uint32_t id = 0, uint16_t x = 0, uint16_t y = 0) {
      const sk_display_packet msg {htole32(SK_DISPLAY_INPUT_MAGIC), SK_DISPLAY_INPUT_VERSION,
        static_cast<uint8_t>(op), 0, htole64(generation_), htole32(id), htole16(x), htole16(y)};
      if (::send(fd_, &msg, sizeof(msg), MSG_NOSIGNAL | MSG_DONTWAIT) == sizeof(msg)) return true;
      // A dropped release could leave a button held. Closing the channel cancels the seat.
      shutdown(fd_, SHUT_RDWR);
      ready_ = active_ = false;
      return false;
    }
    const int fd_;
    std::mutex lock_;
    uint64_t generation_ = 0;
    uint64_t stop_serial_ = 0;
    bool created_ = false;
    bool ready_ = false;
    bool active_ = false;
  };
}
