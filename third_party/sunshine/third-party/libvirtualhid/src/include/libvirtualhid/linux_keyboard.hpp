/**
 * @file linux_keyboard.hpp
 * @brief Linux evdev key translations and Unicode input-method sequences shared
 *        by virtual keyboards and application-owned compositor seats.
 */
#pragma once

#include <algorithm>
#include <array>
#include <format>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>
#include <linux/input-event-codes.h>
#include <libvirtualhid/types.hpp>

namespace lvh::linux_keyboard {
  template<typename Target, std::size_t Size>
  std::optional<Target> mapped_keyboard_code(
    KeyboardKeyCode key_code,
    const std::array<std::pair<KeyboardKeyCode, Target>, Size> &mappings
  ) {
    const auto it = std::ranges::find_if(mappings, [key_code](const auto &mapping) {
      return mapping.first == key_code;
    });
    if (it == mappings.end()) {
      return std::nullopt;
    }
    return it->second;
  }

  inline int key_code_to_linux(KeyboardKeyCode key_code) {
    static constexpr std::array<std::pair<KeyboardKeyCode, int>, 47> special_keys {{
      {0x08, KEY_BACKSPACE},
      {0x09, KEY_TAB},
      {0x0D, KEY_ENTER},
      {0x10, KEY_LEFTSHIFT},
      {0xA0, KEY_LEFTSHIFT},
      {0x11, KEY_LEFTCTRL},
      {0xA2, KEY_LEFTCTRL},
      {0x12, KEY_LEFTALT},
      {0xA4, KEY_LEFTALT},
      {0x14, KEY_CAPSLOCK},
      {0x1B, KEY_ESC},
      {0x20, KEY_SPACE},
      {0x21, KEY_PAGEUP},
      {0x22, KEY_PAGEDOWN},
      {0x23, KEY_END},
      {0x24, KEY_HOME},
      {0x25, KEY_LEFT},
      {0x26, KEY_UP},
      {0x27, KEY_RIGHT},
      {0x28, KEY_DOWN},
      {0x2C, KEY_SYSRQ},
      {0x2D, KEY_INSERT},
      {0x2E, KEY_DELETE},
      {0x5B, KEY_LEFTMETA},
      {0x5C, KEY_RIGHTMETA},
      {0x6A, KEY_KPASTERISK},
      {0x6B, KEY_KPPLUS},
      {0x6D, KEY_KPMINUS},
      {0x6E, KEY_KPDOT},
      {0x6F, KEY_KPSLASH},
      {0x90, KEY_NUMLOCK},
      {0x91, KEY_SCROLLLOCK},
      {0xA1, KEY_RIGHTSHIFT},
      {0xA3, KEY_RIGHTCTRL},
      {0xA5, KEY_RIGHTALT},
      {0xBA, KEY_SEMICOLON},
      {0xBB, KEY_EQUAL},
      {0xBC, KEY_COMMA},
      {0xBD, KEY_MINUS},
      {0xBE, KEY_DOT},
      {0xBF, KEY_SLASH},
      {0xC0, KEY_GRAVE},
      {0xDB, KEY_LEFTBRACE},
      {0xDC, KEY_BACKSLASH},
      {0xDD, KEY_RIGHTBRACE},
      {0xDE, KEY_APOSTROPHE},
      {0xE2, KEY_102ND},
    }};

    if (const auto linux_key = mapped_keyboard_code(key_code, special_keys); linux_key.has_value()) {
      return linux_key.value();
    }

    if (key_code >= 0x30 && key_code <= 0x39) {
      static constexpr std::array digit_keys {
        KEY_0,
        KEY_1,
        KEY_2,
        KEY_3,
        KEY_4,
        KEY_5,
        KEY_6,
        KEY_7,
        KEY_8,
        KEY_9,
      };
      return digit_keys[key_code - 0x30];
    }
    if (key_code >= 0x41 && key_code <= 0x5A) {
      static constexpr std::array letter_keys {
        KEY_A,
        KEY_B,
        KEY_C,
        KEY_D,
        KEY_E,
        KEY_F,
        KEY_G,
        KEY_H,
        KEY_I,
        KEY_J,
        KEY_K,
        KEY_L,
        KEY_M,
        KEY_N,
        KEY_O,
        KEY_P,
        KEY_Q,
        KEY_R,
        KEY_S,
        KEY_T,
        KEY_U,
        KEY_V,
        KEY_W,
        KEY_X,
        KEY_Y,
        KEY_Z,
      };
      return letter_keys[key_code - 0x41];
    }
    if (key_code >= 0x60 && key_code <= 0x69) {
      static constexpr std::array keypad_digit_keys {
        KEY_KP0,
        KEY_KP1,
        KEY_KP2,
        KEY_KP3,
        KEY_KP4,
        KEY_KP5,
        KEY_KP6,
        KEY_KP7,
        KEY_KP8,
        KEY_KP9,
      };
      return keypad_digit_keys[key_code - 0x60];
    }
    if (key_code >= 0x70 && key_code <= 0x87) {
      static constexpr std::array function_keys {
        KEY_F1,
        KEY_F2,
        KEY_F3,
        KEY_F4,
        KEY_F5,
        KEY_F6,
        KEY_F7,
        KEY_F8,
        KEY_F9,
        KEY_F10,
        KEY_F11,
        KEY_F12,
        KEY_F13,
        KEY_F14,
        KEY_F15,
        KEY_F16,
        KEY_F17,
        KEY_F18,
        KEY_F19,
        KEY_F20,
        KEY_F21,
        KEY_F22,
        KEY_F23,
        KEY_F24,
      };
      return function_keys[key_code - 0x70];
    }

    return -1;
  }

  inline std::vector<std::uint32_t> decode_utf8(std::string_view text) {
    std::vector<std::uint32_t> codepoints;
    const auto bytes = std::as_bytes(std::span {text.data(), text.size()});
    for (std::size_t i = 0; i < text.size();) {
      const auto first = bytes[i];
      std::uint32_t codepoint = 0;
      std::size_t length = 0;

      if (const auto first_value = std::to_integer<std::uint32_t>(first); first_value <= 0x7FU) {
        codepoint = first_value;
        length = 1;
      } else if ((first & std::byte {0xE0}) == std::byte {0xC0}) {
        codepoint = std::to_integer<std::uint32_t>(first & std::byte {0x1F});
        length = 2;
      } else if ((first & std::byte {0xF0}) == std::byte {0xE0}) {
        codepoint = std::to_integer<std::uint32_t>(first & std::byte {0x0F});
        length = 3;
      } else if ((first & std::byte {0xF8}) == std::byte {0xF0}) {
        codepoint = std::to_integer<std::uint32_t>(first & std::byte {0x07});
        length = 4;
      } else {
        ++i;
        continue;
      }

      if (i + length > text.size()) {
        break;
      }

      bool valid = true;
      for (std::size_t offset = 1; offset < length; ++offset) {
        const auto next = bytes[i + offset];
        if ((next & std::byte {0xC0}) != std::byte {0x80}) {
          valid = false;
          break;
        }
        codepoint = (codepoint << 6U) | std::to_integer<std::uint32_t>(next & std::byte {0x3F});
      }

      if (valid) {
        codepoints.push_back(codepoint);
        i += length;
      } else {
        ++i;
      }
    }

    return codepoints;
  }

  inline std::string uppercase_hex(std::uint32_t codepoint) {
    return std::format("{:X}", codepoint);
  }

  inline KeyboardKeyCode hex_digit_key_code(char digit) {
    if (digit >= '0' && digit <= '9') {
      return static_cast<KeyboardKeyCode>(0x30 + (digit - '0'));
    }
    return static_cast<KeyboardKeyCode>(0x41 + (digit - 'A'));
  }

  template<std::size_t Count, class SubmitKeyEvent>
  OperationStatus submit_keyboard_events(const std::array<KeyboardEvent, Count> &events, SubmitKeyEvent &submit_key_event) {
    for (const auto &event : events) {
      if (const auto status = submit_key_event(event); !status.ok()) {
        return status;
      }
    }
    return OperationStatus::success();
  }

  template<class SubmitKeyEvent>
  OperationStatus type_text_with_unicode_hex(std::string_view text, SubmitKeyEvent submit_key_event) {
    static constexpr std::array<KeyboardEvent, 6> unicode_hex_prefix {{
      {.key_code = 0xA2, .pressed = true},
      {.key_code = 0xA0, .pressed = true},
      {.key_code = 0x55, .pressed = true},
      {.key_code = 0x55, .pressed = false},
      {.key_code = 0xA0, .pressed = false},
      {.key_code = 0xA2, .pressed = false},
    }};
    static constexpr std::array<KeyboardEvent, 2> unicode_hex_suffix {{
      {.key_code = 0x0D, .pressed = true},
      {.key_code = 0x0D, .pressed = false},
    }};

    for (const auto codepoint : decode_utf8(text)) {
      const auto hex = uppercase_hex(codepoint);

      if (const auto status = submit_keyboard_events(unicode_hex_prefix, submit_key_event); !status.ok()) {
        return status;
      }

      for (const auto digit : hex) {
        const auto key_code = hex_digit_key_code(digit);
        const std::array<KeyboardEvent, 2> digit_events {{
          {.key_code = key_code, .pressed = true},
          {.key_code = key_code, .pressed = false},
        }};
        if (const auto status = submit_keyboard_events(digit_events, submit_key_event); !status.ok()) {
          return status;
        }
      }

      if (const auto status = submit_keyboard_events(unicode_hex_suffix, submit_key_event); !status.ok()) {
        return status;
      }
    }

    return OperationStatus::success();
  }
}  // namespace lvh::linux_keyboard
