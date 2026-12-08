/**
 * @file tests/unit/platform/linux/test_application_owner.cpp
 * @brief Verify Linux application ownership across normal and unexpected encoder exit.
 */
#ifdef __linux__
  #include "src/platform/linux/application_owner.h"

  #include <cerrno>
  #include <gtest/gtest.h>
  #include <poll.h>
  #include <sys/syscall.h>
  #include <sys/wait.h>
  #include <unistd.h>

namespace {
  /** @brief Test PIDs from a freshly launched application group. */
  struct application_pids_t {
    pid_t leader;  ///< Supervisor and group leader.
    pid_t app;  ///< Executable's first process.
    pid_t child;  ///< Descendant in the same application group.
  };

  /** @brief Isolate an encoder fixture and retain only descriptors for known test processes. */
  class application_fixture_t {
  public:
    /** @brief Start the encoder fixture and report its application group once initialized. @param detached_child Start the descendant in a new session. @return Whether the fixture is ready. */
    bool start(bool detached_child = false, bool private_display = false) {
      int pipe[2];
      if (::pipe(pipe) != 0) {
        return false;
      }
      encoder_ = fork();
      if (encoder_ == 0) {
        close(pipe[0]);
        const auto owner = getpid();
        const auto leader = fork();
        if (leader == 0) {
          if (setpgid(0, 0) != 0) {
            _exit(2);
          }
          _exit(platf::application_owner::supervise(owner, private_display, [&](const sigset_t &mask) {
            const auto app = fork();
            if (app == 0) {
              if (sigprocmask(SIG_SETMASK, &mask, nullptr) != 0) {
                _exit(3);
              }
              int ready[2];
              if (::pipe(ready) != 0) {
                _exit(4);
              }
              const auto child = fork();
              if (child < 0) {
                _exit(4);
              }
              if (child > 0) {
                close(ready[1]);
                char ack;
                if (read(ready[0], &ack, sizeof(ack)) != sizeof(ack)) {
                  _exit(5);
                }
                close(ready[0]);
                const application_pids_t pids {getppid(), getpid(), child};
                if (write(pipe[1], &pids, sizeof(pids)) != sizeof(pids)) {
                  _exit(5);
                }
              } else {
                close(ready[0]);
                if (detached_child && setsid() < 0) {
                  _exit(7);
                }
                const char ack = 1;
                if (write(ready[1], &ack, sizeof(ack)) != sizeof(ack)) {
                  _exit(7);
                }
                close(ready[1]);
              }
              close(pipe[1]);
              while (true) {
                pause();
              }
            }
            close(pipe[1]);
            return app;
          }));
        }
        close(pipe[1]);
        if (leader < 0) {
          _exit(6);
        }
        while (true) {
          if (waitpid(leader, nullptr, 0) >= 0 || errno != EINTR) {
            _exit(0);
          }
        }
      }
      close(pipe[1]);
      pollfd ready {pipe[0], POLLIN, 0};
      const auto received = poll(&ready, 1, 3000) > 0 &&
                            read(pipe[0], &pids_, sizeof(pids_)) == sizeof(pids_);
      close(pipe[0]);
      if (encoder_ <= 0 || !received || pids_.leader <= 1 || pids_.app <= 1 || pids_.child <= 1) {
        return false;
      }
      group_fd_ = fd_for(pids_.leader);
      app_fd_ = fd_for(pids_.app);
      child_fd_ = fd_for(pids_.child);
      return group_fd_ >= 0 && app_fd_ >= 0 && child_fd_ >= 0 &&
             getpgid(pids_.app) == pids_.leader &&
             getpgid(pids_.child) == (detached_child ? pids_.child : pids_.leader);
    }

    /** @brief Simulate the ordinary stop signal sent by the renderer. @return Whether signaling succeeded. */
    bool stop() const {
      return kill(-pids_.leader, SIGTERM) == 0;
    }

    /** @brief End the tracked executable while its child remains alive. */
    bool crash_primary() const {
      return syscall(SYS_pidfd_send_signal, app_fd_, SIGKILL, nullptr, 0) == 0;
    }

    bool child_survives_primary() const {
      return exited(app_fd_, 1500) && !exited(child_fd_, 100);
    }

    /** @brief End only the isolated encoder process. @return Whether signaling succeeded. */
    bool crash() const {
      return kill(encoder_, SIGKILL) == 0;
    }

    /** @brief Wait for the same retained processes to exit. @return True if no group member remains alive. */
    bool exited() const {
      return exited(group_fd_, 3000) && exited(app_fd_, 3000) && exited(child_fd_, 3000);
    }

    /** @brief Clean up only the recorded fixture processes. */
    ~application_fixture_t() {
      if (group_fd_ >= 0 && !exited(group_fd_, 0) && getpgid(pids_.leader) == pids_.leader) {
        kill(-pids_.leader, SIGKILL);
      }
      if (encoder_ > 0) {
        kill(encoder_, SIGKILL);
        while (waitpid(encoder_, nullptr, 0) < 0 && errno == EINTR) {}
      }
      for (const auto fd : {app_fd_, child_fd_}) {
        if (fd >= 0 && !exited(fd, 0)) {
          syscall(SYS_pidfd_send_signal, fd, SIGKILL, nullptr, 0);
        }
      }
      for (const auto fd : {group_fd_, app_fd_, child_fd_}) {
        if (fd >= 0) {
          close(fd);
        }
      }
    }

  private:
    /** @brief Retain a process identity. @param pid Test child PID. @return Linux PID descriptor. */
    static int fd_for(pid_t pid) {
      return static_cast<int>(syscall(SYS_pidfd_open, pid, 0));
    }

    /** @brief Observe a retained process exiting. @param fd PID descriptor. @param timeout_ms Poll deadline. @return True when the process exited. */
    static bool exited(int fd, int timeout_ms) {
      pollfd event {fd, POLLIN, 0};
      return poll(&event, 1, timeout_ms) > 0 && (event.revents & POLLIN);
    }

    pid_t encoder_ {-1};  ///< Isolated fake encoder, directly owned by the test.
    application_pids_t pids_ {};  ///< Verified application group IDs.
    int group_fd_ {-1};  ///< Retained worker identity.
    int app_fd_ {-1};  ///< Retained application identity.
    int child_fd_ {-1};  ///< Retained application descendant.
  };

  TEST(LinuxApplicationOwnerTest, GroupStopReapsApplicationAndChild) {
    application_fixture_t app;
    ASSERT_TRUE(app.start());
    ASSERT_TRUE(app.stop());
    EXPECT_TRUE(app.exited());
  }

  TEST(LinuxApplicationOwnerTest, PrivateCompositorDeathClosesItsAdoptedDescendant) {
    application_fixture_t app;
    ASSERT_TRUE(app.start(true, true));
    ASSERT_TRUE(app.crash_primary());
    EXPECT_TRUE(app.exited());
  }

  TEST(LinuxApplicationOwnerTest, OrdinaryWaitAllKeepsTheChildAfterItsPrimaryExits) {
    application_fixture_t app;
    ASSERT_TRUE(app.start());
    ASSERT_TRUE(app.crash_primary());
    EXPECT_TRUE(app.child_survives_primary());
    ASSERT_TRUE(app.stop());
    EXPECT_TRUE(app.exited());
  }

  TEST(LinuxApplicationOwnerTest, EncoderDeathClosesTheOwnedGroup) {
    application_fixture_t app;
    ASSERT_TRUE(app.start());
    ASSERT_TRUE(app.crash());
    EXPECT_TRUE(app.exited());
  }

  TEST(LinuxApplicationOwnerTest, EncoderDeathClosesAnAdoptedDescendant) {
    application_fixture_t app;
    ASSERT_TRUE(app.start(true));
    ASSERT_TRUE(app.crash());
    EXPECT_TRUE(app.exited());
  }

  TEST(LinuxApplicationOwnerTest, GroupStopAlsoClosesAnAdoptedDescendant) {
    application_fixture_t app;
    ASSERT_TRUE(app.start(true));
    ASSERT_TRUE(app.stop());
    EXPECT_TRUE(app.exited());
  }

  TEST(LinuxApplicationOwnerTest, RefusesToLaunchWithoutASeparateGroup) {
    bool launched = false;
    EXPECT_EQ(platf::application_owner::supervise(-1, false, [&](const sigset_t &) {
      launched = true;
      return -1;
    }), 1);
    EXPECT_FALSE(launched);
  }
}  // namespace
#endif
