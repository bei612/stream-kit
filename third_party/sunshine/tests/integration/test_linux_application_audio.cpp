/**
 * @file tests/integration/test_linux_application_audio.cpp
 * @brief Opt-in real PulseAudio application-monitor isolation and retirement checks.
 */
#if defined(__linux__)
#include "src/platform/audio_capture.h"

#include <algorithm>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <gtest/gtest.h>
#include <pulse/simple.h>
#include <signal.h>
#include <spawn.h>
#include <string>
#include <string_view>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>

extern char **environ;  ///< Inherited environment containing the isolated PulseAudio socket.

namespace {
  /** @brief Portable FILE owner, without libc function attributes in a template argument. */
  struct file_deleter_t {
    /** @brief Close a test-owned temporary file. @param file Open temporary PCM file. */
    void operator()(FILE *file) const {
      std::fclose(file);
    }
  };

  /** @brief Separate playback process used to detect accidental whole-sink capture. */
  class playback_process_t {
  public:
    /** @brief Stop and reap only the test-owned child. */
    ~playback_process_t() {
      if (pid_ <= 0) {
        return;
      }
      pid_t result;
      do {
        result = waitpid(pid_, nullptr, WNOHANG);
      } while (result < 0 && errno == EINTR);
      if (result == 0) {
        kill(pid_, SIGTERM);
        while (waitpid(pid_, nullptr, 0) < 0 && errno == EINTR) {}
      }
    }

    /** @brief Read the unreaped child identity. @return PID of the test-owned playback process. */
    pid_t pid() const {
      return pid_;
    }

    /** @brief Play a tone in its own launch group. @param sink Isolated test sink. @param hz Test frequency. @return True on launch. */
    bool start(const char *sink, double hz) {
      auto file = std::unique_ptr<FILE, file_deleter_t>(std::tmpfile());
      if (!file) {
        return false;
      }
      for (int frame = 0; frame < 48000 * 15; ++frame) {
        const float value = 0.1f * std::sin(frame * 6.283185307179586 * hz / 48000.0);
        const float samples[] {value, value};
        if (std::fwrite(samples, sizeof(float), 2, file.get()) != 2) {
          return false;
        }
      }
      std::rewind(file.get());
      std::vector<std::string> arguments {"pacat", "--playback", "--raw", "--rate=48000", "--channels=2",
                                          std::string("--format=") + pa_sample_format_to_string(PA_SAMPLE_FLOAT32NE),
                                          std::string("--device=") + sink};
      std::vector<char *> argv;
      for (auto &argument : arguments) {
        argv.push_back(argument.data());
      }
      argv.push_back(nullptr);
      posix_spawn_file_actions_t actions;
      if (posix_spawn_file_actions_init(&actions) != 0) {
        return false;
      }
      auto redirected = posix_spawn_file_actions_adddup2(&actions, fileno(file.get()), STDIN_FILENO);
      if (redirected == 0 && fileno(file.get()) != STDIN_FILENO) {
        redirected = posix_spawn_file_actions_addclose(&actions, fileno(file.get()));
      }
      posix_spawnattr_t attributes;
      if (posix_spawnattr_init(&attributes) != 0) {
        posix_spawn_file_actions_destroy(&actions);
        return false;
      }
      const auto group = posix_spawnattr_setpgroup(&attributes, 0);
      const auto flags = posix_spawnattr_setflags(&attributes, POSIX_SPAWN_SETPGROUP);
      pid_t child = -1;
      const auto result = redirected == 0 && group == 0 && flags == 0 ? posix_spawnp(&child, "pacat", &actions, &attributes, argv.data(), environ) : EINVAL;
      posix_spawnattr_destroy(&attributes);
      posix_spawn_file_actions_destroy(&actions);
      if (result == 0) {
        pid_ = child;
      }
      return result == 0;
    }

  private:
    pid_t pid_ {-1};  ///< Child identity retained until waitpid reaps it.
  };

  /** @brief Measure a tone in one stereo PCM packet. @param samples Interleaved PCM. @param hz Frequency. @return Amplitude. */
  double tone_amplitude(const std::vector<float> &samples, double hz) {
    double real = 0;
    double imaginary = 0;
    const auto frames = samples.size() / 2;
    for (std::size_t frame = 0; frame < frames; ++frame) {
      const auto phase = frame * 6.283185307179586 * hz / 48000.0;
      const auto sample = (samples[frame * 2] + samples[frame * 2 + 1]) * 0.5;
      real += sample * std::cos(phase);
      imaginary += sample * std::sin(phase);
    }
    return 2 * std::hypot(real, imaginary) / frames;
  }

  /** @brief Test launch whose live membership is controlled independently of audio capture. */
  class audio_test_target_t final: public capture::target_t {
  public:
    std::atomic_bool admit {false};  ///< Admit only this test's playback process when enabled.
    std::uint32_t process_id() const override {
      return getpid();
    }
    bool alive() const override {
      return !retired();
    }
    bool contains(std::uint32_t pid) const override {
      return alive() && admit.load() && pid == process_id();
    }
    capture::renderer_ptr renderer() const override {
      return nullptr;
    }
  };

  TEST(LinuxApplicationAudio, RejectsMissingTargetAndUnsupportedLayout) {
    EXPECT_EQ(platf::application_microphone({}, 2, 48000, 960, true), nullptr);
    auto target = std::make_shared<audio_test_target_t>();
    EXPECT_EQ(platf::application_microphone(target, 3, 48000, 960, true), nullptr);
    EXPECT_EQ(platf::application_microphone(target, 2, 48000, 4800, true), nullptr);
    target->retire();
    EXPECT_EQ(platf::application_microphone(target, 2, 48000, 960, true), nullptr);
  }

  TEST(LinuxApplicationAudio, RealMonitorExcludesUnownedAudioAndStopsOnRetirement) {
    const auto enabled = std::getenv("STREAM_KIT_TEST_PULSE_APPLICATION_AUDIO");
    const auto sink = std::getenv("PULSE_SINK");
    if (!enabled || std::string_view(enabled) != "1" || !sink || !*sink) {
      GTEST_SKIP() << "Requires explicit opt-in and an isolated test PULSE_SINK";
    }
    playback_process_t owned;
    playback_process_t foreign;
    ASSERT_TRUE(owned.start(sink, 997.0));
    ASSERT_TRUE(foreign.start(sink, 1477.0));
    auto target = capture::bind_application(owned.pid(), owned.pid(), owned.pid());
    ASSERT_NE(target, nullptr);
    ASSERT_TRUE(target->contains(owned.pid()));
    ASSERT_FALSE(target->contains(foreign.pid()));
    auto mic = platf::application_microphone(target, 2, 48000, 960, true);
    ASSERT_NE(mic, nullptr);
    // Prove the competing process really produced its tone before checking isolation.
    {
      const pa_sample_spec spec {PA_SAMPLE_FLOAT32NE, 48000, 2};
      const pa_buffer_attr attr {48000 * 2 * sizeof(float) * 60 / 1000, UINT32_MAX, UINT32_MAX, UINT32_MAX, 960 * 2 * sizeof(float)};
      int error = 0;
      const auto monitor_name = std::string(sink) + ".monitor";
      auto monitor = std::unique_ptr<pa_simple, decltype(&pa_simple_free)>(
        pa_simple_new(nullptr, "stream-kit-test-reference", PA_STREAM_RECORD, monitor_name.c_str(), "fixture-reference", &spec, nullptr, &attr, &error), pa_simple_free
      );
      ASSERT_NE(monitor, nullptr);
      std::vector<float> reference(1920);
      double amplitude = 0;
      double owned_reference = 0;
      for (int i = 0; i < 30; ++i) {
        ASSERT_EQ(pa_simple_read(monitor.get(), reference.data(), reference.size() * sizeof(float), &error), 0);
        amplitude = std::max(amplitude, tone_amplitude(reference, 1477.0));
        owned_reference = std::max(owned_reference, tone_amplitude(reference, 997.0));
      }
      ASSERT_GT(amplitude, 0.05) << "Foreign tone was not present; isolation test cannot proceed";
      ASSERT_GT(owned_reference, 0.05) << "Owned tone was not present; capture test cannot proceed";
    }
    std::vector<float> samples(1920);
    // A running null sink can have rendered two seconds ahead before the
    // per-stream monitor is attached. Check bounded startup separately from
    // continuous capture; never make silence satisfy the steady-state test.
    const auto started = std::chrono::steady_clock::now();
    const auto deadline = started + std::chrono::seconds(3);
    bool started_audio = false;
    while (std::chrono::steady_clock::now() < deadline) {
      ASSERT_EQ(mic->sample(samples), platf::capture_e::ok);
      ASSERT_LT(tone_amplitude(samples, 1477.0), 0.02) << "Foreign audio leaked during startup";
      if (tone_amplitude(samples, 997.0) > 0.05) {
        started_audio = true;
        break;
      }
    }
    const auto startup_ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - started).count();
    RecordProperty("startup_ms", startup_ms);
    ASSERT_TRUE(started_audio) << "No application audio within 3 seconds";
    double energy = 0;
    double owned_amplitude = 0;
    int audible_packets = 0;
    int first_audible_packet = -1;
    for (int i = 0; i < 100; ++i) {
      ASSERT_EQ(mic->sample(samples), platf::capture_e::ok);
      const auto amplitude = tone_amplitude(samples, 997.0);
      owned_amplitude = std::max(owned_amplitude, amplitude);
      if (amplitude > 0.05) {
        ++audible_packets;
        if (first_audible_packet < 0) {
          first_audible_packet = i;
        }
      }
      EXPECT_LT(tone_amplitude(samples, 1477.0), 0.02) << "Another process's tone leaked from the shared sink";
      for (float value : samples) {
        energy += value * value;
      }
    }
    EXPECT_GT(energy / (100 * samples.size()), 0.001)
      << "audible packets=" << audible_packets << ", first audible packet=" << first_audible_packet;
    EXPECT_GT(owned_amplitude, 0.05);

    // A scheduling pause can retire a monitor while its recording stream is
    // still closing. Capture must reopen the owned stream and keep excluding
    // other playback on the same sink.
    std::this_thread::sleep_for(std::chrono::milliseconds(120));
    const auto reopened_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
    bool reopened = false;
    while (std::chrono::steady_clock::now() < reopened_deadline) {
      ASSERT_EQ(mic->sample(samples), platf::capture_e::ok);
      ASSERT_LT(tone_amplitude(samples, 1477.0), 0.02) << "Foreign audio leaked after reopening the monitor";
      if (tone_amplitude(samples, 997.0) > 0.05) {
        reopened = true;
        break;
      }
    }
    ASSERT_TRUE(reopened) << "The selected application's audio did not resume after reopening the monitor";

    // Stalls can retire monitors after a connect request has been sent but
    // before its reply is dispatched. Repeated stalls must not leave the
    // server recording into retired monitors.
    for (int attempt = 0; attempt < 15; ++attempt) {
      std::this_thread::sleep_for(std::chrono::milliseconds(90));
      for (int packet = 0; packet <= attempt % 3; ++packet) {
        ASSERT_EQ(mic->sample(samples), platf::capture_e::ok);
        ASSERT_LT(tone_amplitude(samples, 1477.0), 0.02);
      }
    }
    bool audio_after_stalls = false;
    for (int packet = 0; packet < 30; ++packet) {
      ASSERT_EQ(mic->sample(samples), platf::capture_e::ok);
      audio_after_stalls = audio_after_stalls || tone_amplitude(samples, 997.0) > 0.05;
    }
    EXPECT_TRUE(audio_after_stalls);
    FILE *outputs = popen("pactl list source-outputs", "r");
    ASSERT_NE(outputs, nullptr);
    int application_monitors = 0;
    char line[256];
    while (std::fgets(line, sizeof(line), outputs)) {
      if (std::string_view(line).find("application.name = \"stream-kit-application-audio\"") != std::string_view::npos) {
        ++application_monitors;
      }
    }
    ASSERT_EQ(pclose(outputs), 0);
    EXPECT_LE(application_monitors, 1) << "The PulseAudio server kept retired application monitors open";

    target->retire();
    EXPECT_EQ(mic->sample(samples), platf::capture_e::error);
    for (float value : samples) {
      EXPECT_EQ(value, 0.0f);
    }
  }
}  // namespace
#endif
