/**
 * @file tests/unit/platform/linux/test_display_teardown.cpp
 * @brief Verify instance-scoped physical output teardown on a sequenced-packet socket.
 */
#ifdef __linux__
  #include "src/platform/linux/display_touch.h"
  #include <gtest/gtest.h>
  #include <thread>

namespace {
  using namespace std::chrono_literals;

  TEST(DisplayTeardown, RequiresMatchingAckAndCanRetryAfterTimeoutOrError) {
    int fds[2];
    ASSERT_EQ(socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, fds), 0);
    capture::display_touch_t supervisor(fds[0]);
    ASSERT_FALSE(supervisor.prepare_stop(5ms));

    sk_display_packet late {};
    ASSERT_EQ(recv(fds[1], &late, sizeof(late), MSG_DONTWAIT), sizeof(late));
    ASSERT_EQ(late.op, SK_DISPLAY_PREPARE_STOP);
    late.op = SK_DISPLAY_OUTPUT_OFF;
    ASSERT_EQ(send(fds[1], &late, sizeof(late), MSG_NOSIGNAL), sizeof(late));

    std::thread compositor([&]() {
      for (const auto result : {SK_DISPLAY_OUTPUT_ERROR, SK_DISPLAY_OUTPUT_OFF}) {
        pollfd peer {fds[1], POLLIN, 0};
        ASSERT_EQ(poll(&peer, 1, 2000), 1);
        sk_display_packet request {};
        ASSERT_EQ(recv(fds[1], &request, sizeof(request), MSG_DONTWAIT), sizeof(request));
        ASSERT_EQ(request.op, SK_DISPLAY_PREPARE_STOP);
        ASSERT_NE(request.generation, late.generation);
        request.op = result;
        ASSERT_EQ(send(fds[1], &request, sizeof(request), MSG_NOSIGNAL), sizeof(request));
      }
    });
    EXPECT_FALSE(supervisor.prepare_stop(2s));
    EXPECT_TRUE(supervisor.prepare_stop(2s));
    compositor.join();
    close(fds[1]);
    EXPECT_FALSE(supervisor.prepare_stop(2s));
  }
}
#endif
