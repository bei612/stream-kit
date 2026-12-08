project('stream-kit-managed-display', 'c',
  version: '0.1.5',
  license: 'MIT',
  meson_version: '>=0.58.1',
  default_options: [
    'c_std=c11',
    'warning_level=2',
    'werror=true',
  ],
)

add_project_arguments(
  [
    '-DWLR_USE_UNSTABLE',
    '-Wundef',
    '-Wno-unused-parameter',
  ],
  language: 'c',
)

if get_option('buildtype').startswith('debug')
  add_project_arguments('-DDEBUG', language : 'c')
endif

cc = meson.get_compiler('c')

is_freebsd = host_machine.system().startswith('freebsd')
if is_freebsd
  add_project_arguments(
    [
      '-Wno-format-extra-args',
      '-Wno-gnu-zero-variadic-macro-arguments',
    ],
    language: 'c'
  )
endif

wlroots        = dependency('wlroots', version: ['>=0.17.0', '<0.18'])
wayland_protos = dependency('wayland-protocols', version: '>=1.14')
wayland_server = dependency('wayland-server')
xkbcommon      = dependency('xkbcommon')
math           = cc.find_library('m')

wl_protocol_dir = wayland_protos.get_variable('pkgdatadir')
wayland_scanner = find_program('wayland-scanner')
wayland_scanner_server = generator(
  wayland_scanner,
  output: '@BASENAME@-protocol.h',
  arguments: ['server-header', '@INPUT@', '@OUTPUT@'],
)

server_protocols = [
  [wl_protocol_dir, 'stable/xdg-shell/xdg-shell.xml'],
]

server_protos_headers = []

foreach p : server_protocols
  xml = join_paths(p)
  server_protos_headers += wayland_scanner_server.process(xml)
endforeach

server_protos = declare_dependency(
  sources: server_protos_headers,
)

conf_data = configuration_data()
conf_data.set10('CAGE_HAS_XWAYLAND', true)
conf_data.set_quoted('CAGE_VERSION', meson.project_version())
configure_file(input: 'config.h.in', output: 'config.h', configuration: conf_data)

executable(meson.project_name(),
  ['cage.c', 'devices.c', 'idle_inhibit_v1.c', 'managed.c', 'presentation.c', 'output.c', 'seat.c', 'view.c', 'xdg_shell.c', 'xwayland.c'],
  dependencies: [server_protos, wayland_server, wlroots, xkbcommon, math,
                 dependency('xcb'), dependency('xcb-res'), dependency('libsystemd')],
  install: true)
