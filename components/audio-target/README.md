# 原生音频目标与虚拟设备

此组件把已授权客户端麦克风 PCM 写入明确选择的服务器端点，供目标应用从配对录音端点读取。程序音不回灌到目标录音。设备枚举、输出、虚拟设备和开发 probe 分层，生产不调用 AudioRelay 或依赖 VB-CABLE。

## 音频 I/O

I/O 复用锁定的 CPAL，Windows 使用 WASAPI，Linux 使用 PulseAudio/ALSA。当前会话总线输入为 48 kHz、双声道 f32、20 ms 帧；支持设备侧相应 48 kHz 单/双声道 f32/i16/i32，单声道作双声道平均。不支持格式返回明确错误，不用默认设备回退掩盖配置问题。

Windows 上的端点配对检查与 Example 录音使用同一策略。录音端按设备周期取包，并为尚未取出的采样申请 120 ms 环形缓冲，以容纳短暂的线程调度延迟。共享模式下，驱动实际分配的容量可用 `IAudioClient::GetBufferSize` 读取。后续采集发生的中断仍报告为错误。[Microsoft WASAPI 缓冲说明](https://learn.microsoft.com/windows/win32/api/audioclient/nf-audioclient-iaudioclient-initialize)

PCM 队列预分配三个槽位，超过 60 ms 的数据丢弃，队列满覆盖最老帧。每个音频块在读完最后一对左右声道采样时立即释放槽位。实时回调不分配/释放堆内存、不等待锁、不输出日志；无有效资源时输出静音。控制者切换、禁麦或会话失效清空队列，设备致命错误停止接受数据。

`AudioTarget` 拥有原生设备，`TargetMonitor` 只持统计，不延长设备生命周期。设备关闭、代次变化和过期不会携带成功信息。回调活性通过单调时间观测，超过 2 秒未回调报告停滞；状态查询处理错误优先级，不新增常驻线程。

设备采样计数包含静音，设备打开和 PCM 队列流动均不证明目标程序实际录到；录音端点连通、目标选择、回声和延迟须独立核对。

## Windows 虚拟音频

`src/virtual_device` 实现音频专用 USB Audio Class 2 描述符、USB/IP 协议和有界 PCM 调度：固定 48 kHz、双声道 16 bit、播放/录音各一端点并共享时钟。只接受本机回环传输，校验请求和设备归属；关闭时回收线程/连接，流停止、取消和重新配置均清队列。

控制器适配只接受锁定 usbip-win2 ABI，附加到本机端口和明确总线 ID；释放前复核归属，禁止全局端口清理。网关拥有运行期附件，启动失败或异常退出释放，既有组件托管器负责恢复。

安装器/控制服务负责已签名控制器驱动安装和端点准备，音频库不是独立驱动向导。当前正式 Windows 构建已集成该路径，旧的“尚未接入安装器”候选结论不再适用。源码归档、签名库存和共享 Audio 类设备身份见[Windows 安装](../../deploy/windows/README.md)。

每部署持久序列号来自发布身份配置，不硬编码测试设备身份；不启用 testsigning、不借用虚拟显示驱动充当音频设备。开发工具 `examples/virtual_device.rs` 不进入产品。

## Linux 与远端目标

Linux 使用渲染用户已有 PulseAudio/PipeWire-Pulse 音频服务，专用 sink/source 由控制服务准备与释放，不改系统默认设备。原生模块复用和归属检查见[Linux 部署](../../deploy/linux/README.md)。

远端音频目标仍走签名节点状态、短时路由授权与有界 PCM 传输；不是匿名网络声卡，也不代表跨主机应用调度已交付。精确协议见[远端音频契约](../../contracts/audio-devices/remote-target.md)。

## 枚举与路由

使用网关的 `audio-devices` 原生命令或管理页“服务器音频设备”获取稳定 ID。只读枚举不打开播放/采集流、不装驱动。选择必须在实际渲染用户环境下核对，不能把 Session 0 或其他用户的默认设备当目标端点。

配置和实际路由由统一会话管理；客户端麦克风设备 ID 与服务器 render/capture ID 不同。配对测试、目标输出及远端接收共享设备归属检查，防止重复占用或默默选另一设备。

## 开发验证

```sh
cargo test --locked --all-targets
cargo clippy --locked --all-targets -- -D warnings
```

真实录音需显式端点和真实信号。开发用 `audio-probe` 与 [Example](../../example/README.md) 独立发布，不随服务器安装器或 Android APK 交付。原生回调、驱动枚举、目标实录和客户端广播分别证明，当前版本及对应验收边界见[发布基线](../../docs/release-status.md)。
