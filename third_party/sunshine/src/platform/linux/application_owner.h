/**
 * @file src/platform/linux/application_owner.h
 * @brief Lifetime of a managed Linux application process group.
 */
#pragma once

#include <functional>
#include <signal.h>
#include <sys/types.h>

namespace platf::application_owner {
  /**
   * @brief Start and reap an application in the current, isolated process group.
   * @param owner Expected direct parent process, as seen by getppid().
   * @param private_display Whether the tracked executable is the compositor that owns this entire application.
   * @param launch Start the application with the supplied original signal mask and return its PID.
   * @return The application's exit status, or 1 if ownership or launch failed.
   */
  int supervise(pid_t owner, bool private_display, const std::function<pid_t(const sigset_t &)> &launch);
}  // namespace platf::application_owner
