# 发布与部署基线

## Ubuntu 大屏与 Lenovo Pad

2026-12-08 核对。Ubuntu 和 Lenovo 均已安装 **0.1.20**，对应源码 `88a46a182cc49a0c0b00502521d6ab5cef9d721d`。Pad 通过原书签重新取得控制权。两个交付目录均包含 SHA256SUMS。

| 现场设备 | 已安装 | 本机交付文件及 SHA-256 |
| --- | --- | --- |
| Ubuntu 24.04 amd64 | Debian 包 `stream-kit 0.1.20`，三个现役组件均通过 `verify-platform` | `~/Downloads/Stream-Kit-0.1.20/Ubuntu/stream-kit-0.1.20-88a46a182cc4-ubuntu24.04-amd64-setup.run` · `076bee434fe0755adc21ce384544305eec90c0e95811f0d4150fa5b704f52019` |
| Lenovo TB335FC | `io.github.bei612.streamkit`，0.1.20，versionCode 1000057，延用现场签名 | `~/Downloads/Stream-Kit-0.1.20/Android/stream-kit-android-0.1.20-1000057-site.apk` · `d49ed4318b1c9c6bc2c1ce56d8e68e532a4bf0319c8384c842b9d66114817f07` |

平板工具栏显示实际收音状态。关闭麦克风后，展厅数字人头顶提示「平板未开麦」，点击「未开麦 · 开启」后提示消失。现场已核对同一连接上的关闭和重新开启。受管浏览器从仅本席位可读的启动文件取得只读状态权限，控制面保存凭据摘要。`GET /api/v1/managed-input` 根据控制者租约、实际采集状态和网关设备确认返回 `off`、`opening`、`on` 或 `unavailable`。普通浏览器沿用自身的麦克风授权。

现场 GNOME 由其他窗口占焦时，控制者在 Lenovo 上点一次即可调回受管展厅，并在 HDMI 与 Pad 同步打开对应卡片详情。已验证失焦前按住的手势会取消，后续移动、松开以及撤权后的点按均无法带回展厅。目标窗口和代次重新校对后，触摸事件只在应用的私有 seat 上交付。现场复验后恢复了原控制者及产业页，站点证书、应用绑定及服务覆盖均保留。

0.1.17 浏览器客户端在独立网络命名空间通过了两项故障验证。内核丢弃 416 个 UDP 包后，浏览器发出了真实的 WebRTC 断连事件，188 毫秒后同一轨道恢复。另一次只中断第一个心跳请求，客户端暂停控制，505 毫秒后收到服务端授权再恢复，原轨道继续解码。物理 Pad 的现场验证覆盖安装、连接、帧推进和触控，故障注入在隔离浏览器中完成。

12 月 8 日 08:16 通过 USB 复核正在前台运行的实体 Lenovo Pad。0.1.20 的 17 个连续渲染采样窗口累计接收及渲染 3,525 帧，掉帧为 0，采样帧率为 46.2–54.7。同期宿主 Stream Kit 服务的自动重启计数为 0。Sunshine 日志中的约 30 FPS 是最低编码目标，实际 Pad 帧率以播放器和协商出的媒体设置为准。

后续覆盖升级沿用现场证书并递增 versionCode。证书 SHA-256 为 `bb4ef3e190e4b5ce5cfff65cc6788e88792a134eab73fe37237fdbb7f5d08f01`。

### 运行与维护

- 管理入口为 `https://ubuntu-server.local:9000`，媒体网关使用 8080 端口。使用 Pad 的原永久书签。两台设备更换同网段地址后须保持主机名可解析、部署 CA 与应用密钥有效。[地址与信任](lan-address-configuration.md)
- 现场有线和 Wi-Fi 均启用时，按各自接口查询 `ubuntu-server.local` 分别得到 `192.168.0.143` 和 `192.168.0.247`。两个地址访问 9000 和 8080 均通过原部署 CA 校验。Pad 新查询取得 `.143`，观察时已有媒体会话仍通过 `.247` 双向收发。宿主的未限定接口查询也可能取到 Docker 桥接地址。换网或排查掉线时应从 Pad 所在链路确认解析、连接和画面。双网卡回程与入程使用不同接口，现场短时采样未见该会话中断。
- 图形用户登录后由 `stream-kit-hdmi-session.target` 拉起服务。分别用 `systemctl --user is-enabled stream-kit-hdmi-session.target` 和 `systemctl --user is-active stream-kit.service` 核对配置与运行状态。旧的物理输出启动条件已移除。独立的 `stream-kit-display-layout.service` 根据 GNOME 显示变化将实体屏和维护输出设为复制布局。
- 本机已启用独立系统服务 `stream-kit-vkms.service`，在图形登录前创建两个维护输出。现接入的 Mi Monitor（`HDMI-1-0`）与两个维护输出（`Virtual-2-1`、`Virtual-2-2`）实测在同一逻辑显示中以 1920×1080 复制，实体屏为主屏。Pad 已从原书签连接并收到画面。无屏及更换接口已通过布局逻辑回归，真实拔插和整机冷启动仍待现场复验。[维护屏安装与回退](../deploy/linux/README.md#现场-todesk-维护屏)
- 受管显示组件在同一个图形会话呈现应用实例，Pad 接收应用窗口的串流。现场浏览器和数据目录、专用 PulseAudio、应用录音源 `stream_kit_microphone_capture` 均需保留。浏览器配置和音频套接字仍依赖 `~/.local/share/stream-kit-deployment/xorg-trial.yVeCGQGk/`。 专用音频从持久化的用户单元 `stream-kit-field-audio.service` 加载，独立于虚拟显示。HDMI 模式已退出 `:90` 的 Xvfb 和 Openbox。可用 `systemctl --user show stream-kit-field-audio.service -p FragmentPath -p Transient -p BindsTo` 核对其来源，正常应为用户配置目录、`Transient=no` 且 `BindsTo=` 为空。
- SHARP 扬声器用独立的 [节目声输出单元](../deploy/linux/exhibit/systemd/stream-kit-display-audio.service) 和 [路由程序](../deploy/linux/exhibit/display-program-audio.py)。单元随 HDMI 目标及专用音频启动。现场唯一配置 `~/.config/stream-kit/display-audio.json` 指定私有 Pulse 套接字、认证 cookie 的文件位置、节目监听源 `stream_kit_trial_program.monitor` 和经 ELD 核实的 `alsa_output.pci-0000_01_00.1.hdmi-stereo`。本地配置包含路径，cookie 内容由私有音频服务管理。显示器音频端口可用时，节目声的左右声道进入 SHARP。端口离线后关闭此输出支路，端口重新可用时重建。Pad 仍从原节目监听源取音。使用 `systemctl --user status stream-kit-display-audio`、`pw-link -l` 检查 `stream-kit-display-program:receive_FL/FR` 是否连至指定 HDMI 的 `playback_FL/FR`，用 `aplay -l`、`/proc/asound/card0/eld#0.0` 核对 SHARP 名称及声卡。实际接线检查已完成，拔插恢复和现场听感需要现场设备验收。
- 应用登记保留原 ID 和观看密钥。登记入口使用 `/usr/bin/env` 传入专用的数据目录、录音源与现有 Chromium 命令。进程生命周期由受管显示组件负责。原 `launch-kiosk` 与依赖旧父进程关系的脚本供旧版本回退使用。回退时应一并恢复旧应用登记。

### 已取得的验收证据

- 独立 Wayland 和 XWayland 应用均收到两个独立原生触点，并验证了窗口失焦、撤权和旧代次失效。实体 Lenovo 在隔离 Example 的两指按住过程中被撤权，下游 GTK 收到两次取消；旁观者再次操作，事件记录保持不变。[隔离串流运行证据](evidence/ubuntu-private-seat-integration-20261207.json)
- 实际安装后，原书签重新打开同一数字人大屏，Pad 自动获得唯一控制，默认开麦、本地静音。现场点按展开和关闭「入驻企业介绍」，Pad 和 HDMI 同步显示同一弹窗。编码端实际使用 H.264 NVENC。
- 正式 Pad 工具栏显示「直接操作」「原生多点触控」。生产 Web 旁观端协商到原生触控能力；Web 解码由 467 帧增至 1,658 帧，无本地发送轨道。退出 Web 后，Pad 仍是唯一控制者。管理页已用 playwright-cli 核对桌面及移动布局并保存截图。[两端部署与现场输入证据](evidence/ubuntu-lenovo-site-0.1.16.json)
- 独立同负载双订阅短测各采样约 12 秒，旧版和新版两个观看端均无解码掉帧。采样中相关进程的 RSS 加总约 692 → 768 MiB，共享页可能重复计数。这组数据只覆盖当次短测。

## 持续边界

- **Pad 语音问数。** 现场正式数据库与公开大屏的同一发布批次均确认，2026 年 12 月 2 日到访 **337 人次**。0.1.16 使用原音频设置，由独立扬声器经实体 Lenovo 麦克风提问。Pad 按住时目标开麦，松手后关闭。结合现场截图时间，业务侧查到同一会话连续四轮语音提交，四轮均未识别出“到访人次”，均回复“请说明要查询哪个已发布指标”，未产生指标查询结果。独立上行转写曾把“到访人次”识为“百分比”。四次 ASR 请求在相应时刻成功返回；原始音频未留存，不能逐条对齐业务提交文本与上行转写，也无法确定识别偏差发生在哪一环。12 月 7 日 17:03 正式语音轮次 `5c4bc4f7-fdc6-4a0e-a853-4569d2700dd0` 的转写保留了日期和「到访人次」，归档图表含 337。该轮播报只提示查看屏幕，未读出数值。新版在同批数据上已修正单值播报，仍待以实体 Pad 复核实际出声和打断。12 月 7 日 21 时原 Pad 长按、轻移、松开和旋转已在同一 HDMI 应用验证；无声长按两端均显示「正在听」。[本版声学结果](evidence/ubuntu-lenovo-site-0.1.16.json)
- **断电冷启动由现场负责人验证。** 登录自启动配置已核对。新网络环境中的两机冷启动、发现和自动恢复须以实际操作为准。
- 宿主机曾记录 NVMe 读超时。12 月 7 日晚只读 SMART 报告温度 42 °C、寿命已用 3%、主机写入 3.413 TB、介质及数据完整性错误计数为 0。内核在 12 月 6 日 17:56–17:57 报告读超时，随后有两处扇区读取失败。超时根因未定。现有证据也未覆盖本版本在现场连续运行 168 小时。[宿主机记录](evidence/ubuntu-host-nvme-timeout-20261206.json)

## 历史版本

0.1.15 的安装、数字人查询以及当时的专用音频与鼠标兼容模式记录保留在[上一版的现场证据](evidence/ubuntu-lenovo-site-0.1.15.json)。

独立 Example 的实体 Lenovo 声学验证使用 v0.1.13。另一次双端换网、重新发现并恢复 1080p 媒体的验证使用 Ubuntu 候选提交 `579e6d77`。这两项记录保留各自的版本和设备范围。[Example 声学实测](evidence/ubuntu-pad-v0.1.13-example-acoustics-20261206.json) · [换网与媒体恢复](evidence/ubuntu-lan-1080p-media-recovery-579e6d77-20261206.json)

其他设备及公开渠道的验收按对应版本查阅。[历史发布说明](../deploy/releases/) · [Windows 与 Android 0.1.13](../deploy/releases/0.1.13.md) · [按版本归档的现场证据](evidence/)。需要追溯旧排查过程时，使用 `git show 8a71a5fd:docs/release-status.md`。
