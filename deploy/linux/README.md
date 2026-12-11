# Linux 部署实现与维护

客户操作以 [INSTALL.md](INSTALL.md) 为准，该说明随产品分发。本文面向维护开发者；Windows 与 Linux 的服务身份不同，不能套用 SCM、Session ID 或 Windows 虚拟音频驱动。

## 安装器与会话

Ubuntu 24.04 amd64 使用一个含 SHA-256 校验 Debian 载荷的 `.run` 文件。以 root 安装不可变程序及系统运行库，明确选择实际拥有桌面和音频的非 root 渲染用户；控制服务和媒体不以 root 运行。

```sh
sudo bash INSTALLER.run --user RENDER_USER
```

原生 `init-platform` 与 Windows 共用清单验证、独立凭据生成、端口检查和配置准备。安装器启用 `stream-kit.service` 用户服务，服务管理 Sunshine 与网关。没有桌面时用 `--no-start` 延后立即启动，安装器仍离线 enable，后续渲染用户登录时自动运行；不要求安装后再手工补 enable。

原生用户服务遇到启动失败时由 systemd 重试，间隔从 3 秒逐步增加至 30 秒。短时端口冲突解除后服务可自行恢复。管理员主动停止服务后结束重试。故障原因通过 `journalctl --user -u stream-kit.service` 查看。已发布版本的覆盖范围以发布基线为准。

图形会话、用户服务管理器、DISPLAY/WAYLAND 和 PulseAudio/PipeWire-Pulse 必须可用。初始化可在无 GPU/音频流时完成，但初始化成功不是媒体就绪。未自动授予 KMS CAP_SYS_ADMIN，也不新增 root 图形守护进程。

## 目录与来源

| 内容 | 路径 |
| --- | --- |
| 程序根 | `/opt/stream-kit` |
| 控制端与管理资源 | `orchestrator/` |
| 网关与观看资源 | `media-gateway/` |
| Sunshine | `sunshine/bin/sunshine`、`sunshine/bin/stream-kit-managed-display`、`sunshine/share/sunshine` |
| 运行数据 | 渲染用户 `$HOME/.local/share/stream-kit/runtime` |
| 安装记录的渲染用户 | `/var/lib/stream-kit/render-user` |

原生布局唯一目录定义是 `orchestrator/internal/bundle/layouts.json`。Sunshine 使用 platform CMake/DESTDIR 布局，保留 bin/lib/share、ELF RPATH 及私有 Vulkan loader；不是把 Windows 文件平铺到 Linux。媒体资源从当前可执行位置解析。

初始化要求可信归属的私有父目录，拒绝共享可写父目录及覆盖既有目标，发布使用 `RENAME_NOREPLACE` 并同步父目录；不支持时失败，不退回覆盖。失败 staging 保持私有用于诊断。

## 图形、输入与音频

包提供 Sunshine 输入设备规则、uinput/uhid 模块配置，安装后加载及触发相应设备；不扩大所有设备权限。实际窗口/桌面采集及编码能力受图形后端、GPU 驱动和会话影响。

服务在渲染用户已认证的 PulseAudio/PipeWire-Pulse 中准备专用 48 kHz 虚拟 sink/source：

- 输出 ID：`pulseaudio:stream_kit_microphone`。
- 输入 ID：`pulseaudio:stream_kit_microphone_capture`。
- 目标录音程序选择 `StreamKit-Microphone`。

复用匹配模块，拒绝他人占用的同名设备，失败只回滚本次模块；停止时按依赖顺序释放本平台设备，不切换系统默认设备或创建另一套音频服务。

音频服务重启后，可在该用户环境运行 `/opt/stream-kit/orchestrator/orchestrator prepare-audio`，或重启平台服务；`release-audio` 使用同一归属检查释放。生产包不包含原生录音 probe。

在 Ubuntu 数字人大屏应用的管理设置中，将默认麦克风目标设为「本机」，使用上面的输出 ID 和输入 ID。业务浏览器选择 `StreamKit-Microphone`。应用默认目标用于新建的串流会话，按应用设置的生效要求在会话停止后保存。已有会话通过串流管理页的音频目标设置切换。选定目标后，在该会话验证有权控制者的麦克风能抵达目标录音，关麦后目标恢复静音。

### 现场 HDMI 与 Pad

现场业务应用在连接 HDMI 的认证 X11 桌面上全屏显示。用户服务沿用图形会话的 `DISPLAY` 和 `XAUTHORITY`。在管理端给同一个受管应用选择应用窗口采集，Pad 的固定观看链接指向该应用。Sunshine 以进程归属和窗口身份限定采集范围，并在窗口失去输入焦点时收回远程输入。Pad 和 Web 共享应用的媒体流，控制与麦克风仍由服务端授权。

Chromium 参数由管理端保存。现场 Intel 核显已用 `--use-gl=angle --use-angle=gl` 验证 WebGL 硬件渲染，Sunshine 使用 NVENC 编码。其他主机应通过实际 Chromium 渲染器确认驱动和参数。现场服务仅绑定需要的专用音频服务。这样业务页面、编码器与 ASR/TTS 的音频目标可以分别配置。

旧部署改用物理显示时，备份应用配置、用户服务覆盖和现场数据。移除 `DISPLAY=:90` 一类固定虚拟显示覆盖以及虚拟窗口管理器的服务依赖，在维护期间将 [旧投影程序](exhibit/project-to-display.py) 的 `presentation-output` 移入回退备份。无物理屏时，虚拟显示仅供 ToDesk 远程维护，由现场独立配置。切换后验证 HDMI 全屏、原 Pad 链接、远程输入和 HDMI 画面同步，并回读专用音频及自启配置。整机冷启动通过现场维护窗口实际验收。

物理 HDMI 展厅使用 [图形会话目标](exhibit/systemd/stream-kit-hdmi-session.target) 自动启动。将目标安装到渲染用户的 systemd 用户单元目录，将 [会话成员配置](exhibit/systemd/hdmi-session.conf) 放入 `stream-kit.service.d/`。如现场运行独立的 `stream-kit-field-audio.service`，将 [音频恢复配置](exhibit/systemd/hdmi-audio-recovery.conf) 放入该单元的覆盖目录，保留其现有音频就绪检查和失败重试。验证 HDMI 目标可启动后，保留 `graphical-session.target` 对它的启用链接，停用 `default.target` 下的旧 `stream-kit.service` 和 `stream-kit-field-session.target` 启动入口。只调整下次启动时可使用 `systemctl --user --no-reload disable`，把正在运行的旧音频或虚拟显示单元换代留在维护窗口。专用音频恢复后，只有仍在运行的 HDMI 会话目标才会重新启动串流服务。结束 HDMI 会话时停止该目标。

需要大屏扬声器同步播出时，安装 `exhibit/display-program-audio.py` 到 `~/.local/lib/stream-kit/`，将 `exhibit/systemd/stream-kit-display-audio.service` 装入 `~/.config/systemd/user/`。在 `~/.config/stream-kit/display-audio.json` 指定 `pulse_socket`、`pulse_cookie`（绝对文件路径）和 `program_monitor`（展厅播放总线的监听源）。图形用户登录后，服务以 RandR 中已启用的主物理屏为准。只有一台已启用的实体屏时也可自动选择。它将 EDID 型号与声卡可用端口匹配，并在系统报告连接器标识时结合显卡拓扑。换屏或换口会重新匹配。同一显卡连接同型号显示器时，可在 `connector_sinks` 对象中按显示连接器指定经过核验的音频输出，例如以 `DP-1` 为键，以该口的 `alsa_output.…` 名称为值。主屏没有可匹配的音频端口、识别不唯一或现场只启用了虚拟屏时，本地镜像保持静音。Pad 继续使用原私有节目总线。旧的 `output_sink` 固定选项仅适用于明确需要锁定单个音频端口的现场。配置后执行 `systemctl --user daemon-reload` 和 `systemctl --user enable --now stream-kit-display-audio.service`。通过 `xrandr --current --prop`、`pactl list cards` 和 `pw-link -l` 核对物理屏和节目声的前左、前右连接。仅需 Pad 串流时可停用该单元。

在应用详情的「采集与启动配置」选择「显示启动条件」。默认不限制。按需选择输出，并填写原生分辨率，例如 `1920x1080` 或 `3840x2160`。留空时接受该输出当前的显示模式。停止应用后保存，下次创建应用进程时检查。物理输出未就绪时，管理端仍可访问，观看者会看到等待显示器就绪的提示。实际窗口位置和显示模式由系统及应用配置决定。

GNOME X11 展厅可让实体屏和维护屏显示同一桌面。把 [显示布局程序](exhibit/display-layout.py) 安装到 `~/.local/lib/stream-kit/display-layout.py`，将 [显示布局单元](exhibit/systemd/stream-kit-display-layout.service) 装入 `~/.config/systemd/user/`，执行 `systemctl --user daemon-reload` 和 `systemctl --user enable --now stream-kit-display-layout.service`。程序在图形会话启动及显示器变动后读取当前输出，由 Mutter 验证并应用共享模式，优先 1920×1080，实体屏优先。存在多块实体屏时沿用桌面主屏。在受管实体输出模式下，若主物理屏与维护屏无法复制，则展示期间按主物理屏原生模式使用单屏，停止展示后恢复维护屏。Pad 继续观看同一个受管应用窗口。

展厅需要随 Pad 启停实体视频输出时，在渲染用户的 `~/.config/stream-kit/display-layout.env` 写入 `STREAM_KIT_MANAGE_PHYSICAL_OUTPUT=1`。显示布局单元与串流用户单元读取同一配置，启用前须部署配套的显示组件、串流服务和布局程序，并确保维护输出可单独维持桌面。启动应用时先在维护输出准备全屏画面，再启用实际连接的 HDMI/DP；有权控制者选择「停止远端应用」时，系统先确认物理输出已停止，再关闭应用与渲染。普通离开观看和网络短时中断继续沿用当前展示。显示器在没有视频信号时的待机或提示由显示器决定。

旧展厅迁移时，移除用户服务的 `hdmi-display.conf` 覆盖项及其 `require-hdmi.sh` 和 `hdmi-output` 文件。管理端、串流服务和应用默认随原图形会话正常启动。可在应用详情直接登记浏览器可执行文件、独立用户数据目录、站点地址与启动参数。现场原有 Chrome 配置、系统音频和 ToDesk 的虚拟显示需按各自配置迁移。

### 现场 ToDesk 维护屏

需要两块远程维护屏的 Ubuntu X11 主机可单独安装 [VKMS 系统服务](stream-kit-vkms.service) 和 [配置程序](vkms-maintenance.c)。内核必须提供带 configfs 配置接口的 `vkms` 模块。现场已使用 Ubuntu 内核 `7.0.0-44-generic` 验证。该服务独立于 Stream Kit 产品包和用户会话，显示设备由它创建，布局由 GNOME 用户配置管理。

```sh
vkms_build_dir=$(mktemp -d)
cc -std=c17 -O2 -Wall -Wextra -Wpedantic -Werror \
  deploy/linux/vkms-maintenance.c -o "$vkms_build_dir/stream-kit-vkms"
sudo install -D -m 0755 "$vkms_build_dir/stream-kit-vkms" /usr/local/libexec/stream-kit-vkms
sudo install -D -m 0644 deploy/linux/stream-kit-vkms.service /etc/systemd/system/stream-kit-vkms.service
sudo systemd-analyze verify /etc/systemd/system/stream-kit-vkms.service
sudo systemctl daemon-reload
```

在维护窗口内，从 SSH 备份桌面用户的 `~/.config/monitors.xml`，再运行 `sudo systemctl enable --now stream-kit-vkms.service`。在 GNOME 显示设置保存双屏和三屏扩展布局。有 SHARP 时以 SHARP 为主屏，设为 1920×1080、60 Hz。无 SHARP 时以第一块维护屏为主屏。核对 `systemctl is-enabled stream-kit-vkms`、`systemctl is-active stream-kit-vkms`、`xrandr --listactivemonitors` 及 ToDesk 主控端屏幕菜单和画面。每次人工升级内核、GNOME 或 ToDesk 后，复验两种布局和热插拔。

回退时从 SSH 运行 `sudo systemctl disable --now stream-kit-vkms.service`，恢复原 `monitors.xml`。若 SHARP 在当前 X11 会话中采用了其它模式，用 GNOME 显示设置恢复原分辨率并检查 Pad 同步。

## 网络与更新

默认 loopback HTTP 管理 9000、网关 8080、Sunshine 原生 47989。LAN 需开放对应监听、可信 HTTPS 和实际媒体 UDP。依赖包括 Avahi client、daemon 和名称解析模块，复用 Sunshine 发布，不另加发现服务；是否在客户网络可解析仍须实查。

`GET /api/v1/health` 用于确认管理服务进程可回应。安装和巡检用 `GET /api/v1/ready` 确认应用清单可读、自动启动的组件已就绪。未就绪时返回 503。Pad 按实际呈现帧检查播放进度，连接仍有效时先在原连接请求关键帧，超过恢复窗口后再重新连接。

包管理升级校验并保留既有配置，沿用管理员身份。更新前先停活动串流及用户服务，备份运行数据和旧包。数据库降级需按版本确认。卸载依据安装时记录的渲染用户清理开机启动配置并保留运行数据。有用户管理器时先停止服务，无用户管理器时直接离线清理该用户的启动配置。已发布版本的行为见[发布基线](../../docs/release-status.md)。

## 构建与验证边界

```sh
SUNSHINE_PACKAGE_LAYOUT=platform SUNSHINE_REQUIRE_CLEAN=1 bash scripts/build-sunshine.sh
```

控制/网关/渲染组件同源验证后组装安装器。依赖锁、SBOM、来源、文件摘要、初始化和真实页面检查分别保留；精确版本状态见[发布基线](../../docs/release-status.md)。

Windows 上 Linux 交叉编译不等于原生 Linux 运行。CI 的原生文件权限、音频服务、安装包及实际页面证据也不等于客户 GPU、物理设备或共享 Windows 主机的重启/网络迁移。本轮不要求 Linux 真机验收，不能因此宣称所有 Linux 硬件已通过。
