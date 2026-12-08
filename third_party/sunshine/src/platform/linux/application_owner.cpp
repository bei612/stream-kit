/**
 * @file src/platform/linux/application_owner.cpp
 * @brief Keep an application group bound to its encoder for normal and abnormal exit.
 */
#include "application_owner.h"

#include <cerrno>
#include <chrono>
#include <cstdio>
#include <fstream>
#include <poll.h>
#include <sys/prctl.h>
#include <sys/signalfd.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

namespace platf::application_owner {
  namespace {
    /** @brief Close a process or signal descriptor on scope exit. */
    struct descriptor_t {
      int value;  ///< Owned descriptor, or -1.
      ~descriptor_t() {
        if (value >= 0) {
          close(value);
        }
      }
      descriptor_t(const descriptor_t &) = delete;
      descriptor_t &operator=(const descriptor_t &) = delete;
      explicit descriptor_t(int fd):
          value(fd) {}
    };

    /** @brief Report a launch failure to the existing application output log. @param reason Failed operation. @return Nonzero launch status. */
    int fail(const char *reason) {
      std::fprintf(stderr, "Application ownership: %s\n", reason);
      return 1;
    }

    /** @brief Signal only current children. @param signal Signal to deliver. @param skip_group Group already signaled, or 0. @return Whether the kernel's child listing was available. */
    bool signal_children(int signal, pid_t skip_group = 0) {
      std::ifstream children("/proc/thread-self/children");
      if (!children) {
        return false;
      }
      for (pid_t pid; children >> pid;) {
        if (skip_group && getpgid(pid) == skip_group) {
          continue;
        }
        const descriptor_t child(static_cast<int>(syscall(SYS_pidfd_open, pid, 0)));
        siginfo_t info {};
        // waitid checks the child relationship against the opened identity,
        // even if a task exited while the procfs listing was being read.
        if (child.value >= 0 && waitid(P_PIDFD, static_cast<id_t>(child.value), &info, WEXITED | WNOHANG | WNOWAIT) == 0) {
          syscall(SYS_pidfd_send_signal, child.value, signal, nullptr, 0);
        }
      }
      return true;
    }

    /** @brief Reap remaining descendants after the encoder or the private display exits. @param group Validated group led by the current process. */
    void terminate_remaining_children(pid_t group) {
      // Keep the subreaper alive while its children terminate so it can adopt
      // and release descendants that created a separate process group.
      for (int poll = 0; poll < 100; ++poll) {
        pid_t child;
        do {
          child = waitpid(-1, nullptr, WNOHANG);
        } while (child > 0 || (child < 0 && errno == EINTR));
        if (child < 0 && errno == ECHILD) {
          return;
        }
        if (child < 0 || !signal_children(SIGKILL)) {
          break;
        }
        const timespec delay {0, 20'000'000};
        nanosleep(&delay, nullptr);
      }
      // The verified group leader stayed alive for the whole launch, so this
      // fallback cannot signal a newer, unrelated group with a reused ID.
      kill(-group, SIGKILL);
    }
  }  // namespace

  int supervise(pid_t owner, bool private_display, const std::function<pid_t(const sigset_t &)> &launch) {
    const auto group = getpgrp();
    if (group <= 1 || group != getpid() || owner <= 1 || getppid() != owner) {
      return fail("expected an isolated application group and its encoder parent");
    }
    const descriptor_t encoder(static_cast<int>(syscall(SYS_pidfd_open, owner, 0)));
    if (encoder.value < 0 || getppid() != owner) {
      return fail("could not retain the encoder identity");
    }

    // Keep the group leader alive while applications replace their initial
    // process or while the normal group-wide SIGTERM is being handled.
    sigset_t mask, original;
    sigemptyset(&mask);
    sigaddset(&mask, SIGCHLD);
    sigaddset(&mask, SIGTERM);
    if (sigprocmask(SIG_BLOCK, &mask, &original) < 0 || prctl(PR_SET_CHILD_SUBREAPER, 1) < 0) {
      return fail("could not initialize child process ownership");
    }
    const descriptor_t signals(signalfd(-1, &mask, SFD_CLOEXEC | SFD_NONBLOCK));
    if (signals.value < 0) {
      return fail("could not monitor application signals");
    }

    pollfd events[] {{encoder.value, POLLIN, 0}, {signals.value, POLLIN, 0}};
    if (poll(events, 1, 0) != 0) {
      return fail("encoder ended before application launch");
    }
    const auto application = launch(original);
    if (application <= 0) {
      return fail("could not start the application");
    }

    using clock = std::chrono::steady_clock;
    auto stopped_at = clock::time_point::max();
    int application_status = 0;
    while (true) {
      int status;
      pid_t child;
      while ((child = waitpid(-1, &status, WNOHANG)) > 0) {
        if (child == application) {
          application_status = status;
          if (private_display) {
            // The compositor held the only presentation lease. Descendants
            // cannot provide another frame or acknowledge its teardown.
            terminate_remaining_children(group);
            return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
          }
        }
      }
      if (child < 0 && errno == ECHILD) {
        return WIFEXITED(application_status) ? WEXITSTATUS(application_status) : 128 + WTERMSIG(application_status);
      }
      if (child < 0 && errno == EINTR) {
        continue;
      }
      if (child < 0) {
        break;
      }

      const bool stopping = stopped_at != clock::time_point::max();
      if (stopping) {
        // Detached helpers adopted during shutdown did not receive the
        // process-group signal. Release them without shortening the caller's
        // graceful timeout for members that remain in the application group.
        const auto elapsed = clock::now() - stopped_at;
        signal_children(elapsed < std::chrono::seconds(1) ? SIGTERM : SIGKILL, group);
      }
      const auto ready = poll(events, 2, stopping ? 100 : -1);
      if (ready < 0 && errno == EINTR) {
        continue;
      }
      if (ready == 0) {
        continue;
      }
      if (ready <= 0 || events[0].revents || (events[1].revents & (POLLERR | POLLHUP | POLLNVAL))) {
        break;
      }
      signalfd_siginfo signal {};
      while (read(signals.value, &signal, sizeof(signal)) == static_cast<ssize_t>(sizeof(signal))) {
        if (signal.ssi_signo == SIGTERM && stopped_at == clock::time_point::max()) {
          stopped_at = clock::now();
          // Covers termination arriving before the first application child
          // joined the group as well as a signal addressed only to its leader.
          kill(-group, SIGTERM);
        }
      }
    }
    terminate_remaining_children(group);
    return 1;
  }
}  // namespace platf::application_owner
