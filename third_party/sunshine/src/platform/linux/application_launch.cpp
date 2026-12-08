/**
 * @file src/platform/linux/application_launch.cpp
 * @brief Connect managed Sunshine launches to the Linux application group owner.
 */
#include "application_owner.h"
#include "misc.h"

#include <boost/process/v1.hpp>
#include <boost/process/v1/extend.hpp>
#include <boost/process/v1/posix.hpp>
#include <cerrno>
#include <charconv>
#include <cstdio>
#include <cstring>
#include <poll.h>
#include <sys/capability.h>
#include <sys/socket.h>
#include <unistd.h>

namespace platf {
  namespace bp = boost::process::v1;

  bp::child run_managed_application(int display_fd, const std::string &cmd, boost::filesystem::path &working_dir, const bp::environment &env, FILE *file, std::error_code &ec, bp::group &group) {
    int channel[2];
    if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, channel) != 0) {
      ec = {errno, std::generic_category()};
      return {};
    }
    file_t receiver(channel[0]), sender(channel[1]);
    std::vector<std::string> arguments {"--managed-application-worker", std::to_string(getpid()), cmd};
    if (display_fd >= 0) arguments.emplace_back("--private-display");
    auto launch = [&](const auto &output) {
      if (display_fd >= 0) {
        return bp::child(bp::exe = "/proc/self/exe", bp::args = arguments, env, bp::start_dir(working_dir),
          bp::posix::fd.bind(STDIN_FILENO, sender.el), bp::posix::fd.bind(3, display_fd),
          bp::std_out > output, bp::std_err > output, bp::limit_handles, ec, group);
      }
      return bp::child(bp::exe = "/proc/self/exe", bp::args = arguments, env, bp::start_dir(working_dir),
        bp::posix::fd.bind(STDIN_FILENO, sender.el), bp::std_out > output, bp::std_err > output, bp::limit_handles, ec, group);
    };
    auto worker = file ? launch(file) : launch(bp::null);
    close(sender.release());
    if (ec) {
      return worker;
    }

    // Preserve the launch contract: a successful worker exec alone does not
    // prove that the configured application executable could be started.
    pollfd ready {receiver.el, POLLIN, 0};
    const auto result = poll(&ready, 1, 5000);
    char ack = 0;
    if (result < 0) {
      ec = {errno, std::generic_category()};
    } else if (result == 0) {
      ec = std::make_error_code(std::errc::timed_out);
    } else if (recv(receiver.el, &ack, sizeof(ack), MSG_DONTWAIT) != sizeof(ack) || ack != 1) {
      ec = std::make_error_code(std::errc::io_error);
    }
    return worker;
  }

  int managed_application_worker(int argc, char *argv[]) {
    const bool private_display = argc == 5 && std::strcmp(argv[4], "--private-display") == 0;
    if ((argc != 4 && !private_display) || getuid() != geteuid() || getgid() != getegid()) {
      return 1;
    }
    const auto end = argv[2] + std::strlen(argv[2]);
    pid_t owner;
    const auto parsed = std::from_chars(argv[2], end, owner);
    if (parsed.ec != std::errc {} || parsed.ptr != end) {
      return 1;
    }

    // Re-executing Sunshine can acquire its file capabilities again. The
    // application worker uses only ordinary process ownership operations.
    auto caps = cap_init();
    if (!caps) {
      return 1;
    }
    const auto dropped = cap_set_proc(caps);
    cap_free(caps);
    if (dropped < 0) {
      return 1;
    }
    return application_owner::supervise(owner, private_display, [&](const sigset_t &mask) -> pid_t {
      std::error_code ec;
      const auto reset_signals = bp::extend::on_exec_setup = [&](auto &executor) {
        if (sigprocmask(SIG_SETMASK, &mask, nullptr) < 0) {
          executor.set_error({errno, std::generic_category()}, "reset application signal mask");
        }
      };
      auto launch = [&]() {
        if (private_display) {
          const auto helper = std::filesystem::read_symlink("/proc/self/exe", ec).parent_path() / "stream-kit-managed-display";
          if (ec) return bp::child {};
          // Keep the original Boost command-line parser and quoting for the application argv.
          auto command = "\"" + helper.string() + "\" --input-fd 3 -- " + argv[3];
          return bp::child(command, bp::std_in < bp::null, bp::posix::fd.bind(3, 3),
            bp::posix::fd.bind(STDOUT_FILENO, STDOUT_FILENO), bp::posix::fd.bind(STDERR_FILENO, STDERR_FILENO),
            bp::limit_handles, reset_signals, ec);
        }
        return bp::child(std::string(argv[3]), bp::std_in < bp::null,
          bp::posix::fd.bind(STDOUT_FILENO, STDOUT_FILENO), bp::posix::fd.bind(STDERR_FILENO, STDERR_FILENO),
          bp::limit_handles, reset_signals, ec);
      };
      auto child = launch();
      if (private_display) close(3);
      if (ec) {
        std::fprintf(stderr, "Application could not start: %s\n", ec.message().c_str());
        return -1;
      }
      const auto pid = child.id();
      child.detach();
      const char ack = 1;
      if (send(STDIN_FILENO, &ack, sizeof(ack), MSG_NOSIGNAL) != sizeof(ack)) {
        kill(-getpgrp(), SIGKILL);
      }
      close(STDIN_FILENO);
      return pid;
    });
  }
}  // namespace platf
