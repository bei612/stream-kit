# 发布与部署基线

## Ubuntu 大屏与 Lenovo Pad

2026-12-06 核对。现场独立交付版本为 **0.1.15**，Ubuntu 与 Android 两个安装包来自同一提交 `e70e4a9f6020c272b686e32e67ba57147c76c229`。接手维护时用下表核对运行版本。仓库后续文档和验收工具的提交不会改变已安装的产品。

| 现场设备 | 已安装 | 交付文件 | SHA-256 |
| --- | --- | --- | --- |
| Ubuntu 24.04 amd64 | Debian 包 `stream-kit 0.1.15`，用户服务运行中 | `stream-kit-0.1.15-e70e4a9f6020-ubuntu24.04-amd64-setup.run` | `e6900185ef100e72609200616a59ae8a9cdf3f8984597a1550d73f90eb724bbb` |
| Lenovo TB335FC | `io.github.bei612.streamkit`，0.1.15，versionCode 1000054 | `stream-kit-android-0.1.15-1000054-site.apk` | `f15600a26977b36fcd06142742ba2f7a519135c19f88a5655bc69ba3913594e2` |

本机交付目录为 `~/Downloads/Stream-Kit-0.1.15/Ubuntu-Lenovo-0.1.15/`，内含安装包、使用说明、清单和校验文件。在该目录运行 `sha256sum -c SHA256SUMS`。Pad 安装后的 APK 已回读，摘要与上表一致。后续覆盖升级沿用现场签名证书并递增 versionCode，以保留设备身份和书签。证书 SHA-256 为 `bb4ef3e190e4b5ce5cfff65cc6788e88792a134eab73fe37237fdbb7f5d08f01`。[两端安装与联验证据](evidence/ubuntu-lenovo-site-0.1.15.json)

### 运行与维护

- 现场管理入口为 `https://ubuntu-server.local:9000`，网关使用 8080 端口。Pad 保存应用的永久观看链接。换同一局域网内的地址时须保持主机名可解析，并保留部署 CA 和应用密钥。[地址与信任](lan-address-configuration.md)
- 图形用户登录后由已启用的 `stream-kit-hdmi-session.target` 拉起服务。用 `systemctl --user is-enabled stream-kit-hdmi-session.target` 和 `systemctl --user is-active stream-kit.service` 分别核对登录启动关系及当前运行状态。升级前用 `systemctl --user show stream-kit.service -p DropInPaths` 查看实际覆盖配置，包括现场显示、局域网规则和专用语音源。
- SHARP 现场大屏使用 X11 的 `:0`，输出 `DP-1-0`，1920×1080。Pad 观看和操作此屏上的应用。当前应用使用指定程序采集。产品支持逐应用设置启动显示条件，现场另有服务级 `hdmi-display.conf` 检查，缺少物理屏可能阻止该服务启动。无屏维护用的虚拟桌面和 ToDesk 由现场管理。
- 保留 `~/.local/share/stream-kit/runtime`、用户服务覆盖配置以及 `~/.local/share/stream-kit/exhibit/` 中的启动器和显示检查。当前启动器使用 `/opt/stream-kit-kiosk-trial/chrome`。浏览器配置和专用 PulseAudio 套接字仍使用 `~/.local/share/stream-kit-deployment/xorg-trial.yVeCGQGk/`。这些路径即使带有 trial 字样也属于现场依赖。应用录音源为 `pulseaudio:stream_kit_microphone_capture`。维护时保护同机 ASR、TTS 和数字人服务。

### 已取得的现场证据

| 操作 | 结果 |
| --- | --- |
| Web 与 Lenovo 同看 | 共用应用串流，Web 解码 1920×1080，旁观端无麦克风权限。 |
| Lenovo 手指点按 HDMI 应用 | 当前 Pad 自动获权。现场限制访问 `/dev/uinput`，原生「触摸」不可用。已将 Pad 的触屏模式保存为「点击并拖动」，在实体 Pad 输入点 (680, 1300) 后，HDMI 桌面对应点 (509, 896) 收到左键按下及释放。外接鼠标模式保留「跟随」。 |
| 使用 Pad 书签重新启动 | 设备身份保持，恢复唯一控制、自动开麦和本地声音关闭。 |
| 撤销控制 | 专用目标录音由有信号变为连续 145,608 帧全零。Pad 无法开麦或结束远端。 |
| 控制端确认结束远端 | 应用停止，两端连接移除。原书签可启动新应用会话。 |
| 串流期间的 ASR/TTS | 独立并发请求取得预期识别结果与 24 kHz 回复音频。 |
| 数字人语音问答 | 临时关闭平板的回声消除、降噪和自动增益后，通过实体麦克风问得 2026-12-02 到访 **337 人次**，取得回复音频，随后恢复原配置。 |

同源 Ubuntu 安装包在独立 Example 环境经过编码进程异常退出测试。旧会话停止，旧连接撤销，原书签随后能建立新的串流和采集代次。现场持续稳定性的边界见下节。

[真机联验与逐项结果](evidence/ubuntu-lenovo-site-0.1.15.json) · [安装与管理页验收](evidence/ubuntu-0.1.15-lenovo-field-deployment.json) · [候选包校验](evidence/ubuntu-0.1.15-rc1-package-validation.json)

## 持续边界

- **默认音频处理下的真人近讲问答仍待现场确认。** 现有实验证明上行有声、撤权后静音，以及特定处理设置下业务回答正确。
- **断电冷启动由现场负责人验证。** 登录自启动配置已核对。新网络环境中的两机冷启动、发现和自动恢复须以实际操作为准。
- 宿主机曾记录 NVMe 读超时。设备故障原因和修复情况尚无定论。现有证据也未覆盖本版本在现场连续运行 168 小时。[宿主机记录](evidence/ubuntu-host-nvme-timeout-20261206.json)

## 历史版本

独立 Example 的实体 Lenovo 声学验证使用 v0.1.13。另一次双端换网、重新发现并恢复 1080p 媒体的验证使用 Ubuntu 候选提交 `579e6d77`。这两项记录保留各自的版本和设备范围。[Example 声学实测](evidence/ubuntu-pad-v0.1.13-example-acoustics-20261206.json) · [换网与媒体恢复](evidence/ubuntu-lan-1080p-media-recovery-579e6d77-20261206.json)

其他设备及公开渠道的验收按对应版本查阅。[历史发布说明](../deploy/releases/) · [Windows 与 Android 0.1.13](../deploy/releases/0.1.13.md) · [按版本归档的现场证据](evidence/)。需要追溯旧排查过程时，使用 `git show 8a71a5fd:docs/release-status.md`。
