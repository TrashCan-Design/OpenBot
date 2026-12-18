import { workspacePreparationDockerfile } from "./container-workspace.ts";
import { SHARED_BROWSER_UA } from "./browser/auth-vault.ts";
import { obscuraNoticePayloads } from "./browser-bundle-release.ts";

export const CUA_DRIVER_VERSION = "0.37.0";
export const BASE_IMAGE_REPOSITORY = "docker.io/trycua/xfce-cua";
// Official multi-architecture Cua XFCE 0.1.0 manifest (amd64 + arm64).
export const BASE_IMAGE_DIGEST = "sha256:274eb636f5cf3fc58f705916ee72b7a701270b3877369d08533a385c5325be9b";
export const BASE_IMAGE = `${BASE_IMAGE_REPOSITORY}@${BASE_IMAGE_DIGEST}`;
// localhost/ is explicit: Podman prepends it to unqualified build tags and may then resolve the name on Docker Hub.
// Image and container labels, not this mutable tag, decide compatibility.
export const IMAGE_REPOSITORY = "localhost/openbot/cua-local-vm";
export const IMAGE_LAYER_VERSION = "9";
export const IMAGE_LAYER_LABEL = "com.openmausbot.image-layer";
export const OPENBOT_IMAGE_LAYER_LABEL = "com.openbot.image-layer";
export const IMAGE = `${IMAGE_REPOSITORY}:driver-${CUA_DRIVER_VERSION}-v${IMAGE_LAYER_VERSION}`;
// COMPOSE_PROJECT_NAME=openbot in .env.example produces "openbot-computer" via Docker Compose naming.
// An explicit override takes precedence; otherwise the openbot-first default matches the compose project.
export const CONTAINER =
  process.env.OPENBOT_CONTAINER ??
  process.env.OMB_CONTAINER ??
  "openbot-computer";
export const OPENBOT_MANAGED_LABEL = "com.openbot.local-vm";
export const OPENBOT_DRIVER_LABEL = "com.openbot.cua-driver";
export const OPENBOT_BASE_IMAGE_LABEL = "com.openbot.cua-base";
export const OPENBOT_WORKSPACE_LABEL = "com.openbot.workspace";
export const OPENBOT_TARGET_LABEL = "com.openbot.local-vm-target";
export const MANAGED_LABEL = "com.openmausbot.local-vm";
export const DRIVER_LABEL = "com.openmausbot.cua-driver";
export const BASE_IMAGE_LABEL = "com.openmausbot.cua-base";
export const WORKSPACE_LABEL = "com.openmausbot.workspace";
export const TARGET_LABEL = "com.openmausbot.local-vm-target";
export const VM_WORKSPACE_GUEST = "/home/cua/workspace";
export const DISPLAY = ":1";
export const CUA_SOCKET = "/run/user/1000/openmausbot-cua.sock";
export const CUA_EXECUTABLE = "/usr/local/libexec/openmausbot/cua-driver";

const LINUX_WHEELS = {
  x86_64: {
    url: "https://files.pythonhosted.org/packages/3b/b0/97f6d8828b8a6ca3649ad7150ddbc23addde56f014c9bd407876484ecb8d/cua_driver-0.37.0-py3-none-manylinux_2_31_x86_64.whl",
    sha256: "e530ee36226d99516ef7ec696ba31d516e487ae5e5effdd5e2610c56af3eee19",
  },
  aarch64: {
    url: "https://files.pythonhosted.org/packages/dc/33/81e2531353837f80358fbf56629a74f50d7f097af4b5f67626b0afce2d61/cua_driver-0.37.0-py3-none-manylinux_2_31_aarch64.whl",
    sha256: "1a0103fd7fa5e9d51ee3ce26d502eb4187702282b3f4bcf1e9c09c6ce9f9d558",
  },
} as const;

const NATIVE_REQUIREMENTS = [
  "setuptools==84.2.1 --hash=sha256:ca140b45d5325a9478f880e351484f62fef15f336462e449ca0c03c873d589c2",
  "wheel==0.48.0 --hash=sha256:3217dcc807155e45db462d7ef2431f5ddda0d7273b700d05a67b271ceb1287ab",
  "packaging==26.4 --hash=sha256:81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2",
  "qutebrowser==3.7.0 --hash=sha256:c7f95884ea5e6675e584025bea55cff950c47d749aff7f415f68da03fcce0f92",
  "PyQt6==6.12.1 --hash=sha256:b432aa5ffbdaf90a0b909fd47cb1aa908808ae20928561beed0db9fe2ac6347e",
  "PyQt6-Qt6==6.12.1 --hash=sha256:33208952342131e0477a461e31c654b679fa71b2b32af96422587ed0ea3e47ca",
  "PyQt6-WebEngine==6.140.0 --hash=sha256:4b971079c3bebc14acf143acc2651c920afb9631bc4d42f331e1924e452b76c8",
  "PyQt6-WebEngine-Qt6==6.140.0 --hash=sha256:ee0f4e285ea5e0e973fb75b41c76a26ed3c7c19911eea7d1d42db6743ca10dc7",
  "PyQt6-sip==13.13.1 --hash=sha256:50b6d3a20076457ac1675a235721947b6fd9493017d36b6ef42397a8f38da0f6",
  "Jinja2==3.1.6 --hash=sha256:85ece4451f492d0c13c5dd7c13a64681a86afae63a5f347908daf103ce6d2f67",
  "PyYAML==6.0.4 --hash=sha256:50588147ab2c6a59b5f990a4905db80899a6c2bd197e046a6201f1e67587e794",
  "MarkupSafe==3.0.4 --hash=sha256:434139499bb20b502ed3baa1f169e618f924a97e7a777fea1a49446d80106cf6",
].join("\n");

const DESKTOP_BROWSER_SETUP = `set -eu
desktop_home="$1"
desktop_helpers="$2"
install -d -m 0755 "$desktop_home/.config/xfce4" "$desktop_home/.config/autostart" "$desktop_home/.local/share/applications" "$desktop_helpers"
for entry in firefox.desktop firefox-esr.desktop; do
  printf '%s\\n' '[Desktop Entry]' 'Hidden=true' > "$desktop_home/.config/autostart/$entry"
done
if [ ! -x "$3" ]; then
  if [ -f "$desktop_home/.config/xfce4/helpers.rc" ]; then sed -i '/^WebBrowser=/d' "$desktop_home/.config/xfce4/helpers.rc"; fi
  exit 0
fi
printf '%s\\n' 'WebBrowser=openbot-qutebrowser' 'TerminalEmulator=xfce4-terminal' > "$desktop_home/.config/xfce4/helpers.rc"
printf '%s\\n' '[Desktop Entry]' 'Type=X-XFCE-Helper' 'Name=Qutebrowser' 'Icon=qutebrowser' 'X-XFCE-Category=WebBrowser' 'X-XFCE-Binaries=qutebrowser;' 'X-XFCE-Commands=qutebrowser --config /etc/qutebrowser/config.py;' 'X-XFCE-CommandsWithParameter=qutebrowser --config /etc/qutebrowser/config.py "%s";' > "$desktop_helpers/openbot-qutebrowser.desktop"
printf '%s\\n' '[Desktop Entry]' 'Type=Application' 'Name=Qutebrowser' 'Exec=/usr/local/bin/qutebrowser --config /etc/qutebrowser/config.py %u' 'Terminal=false' 'MimeType=text/html;x-scheme-handler/http;x-scheme-handler/https;' > "$desktop_home/.local/share/applications/openbot-qutebrowser.desktop"
printf '%s\\n' '[Default Applications]' 'text/html=openbot-qutebrowser.desktop' 'x-scheme-handler/http=openbot-qutebrowser.desktop' 'x-scheme-handler/https=openbot-qutebrowser.desktop' > "$desktop_home/.config/mimeapps.list"`;

export function nativeBrowserDockerfile(): string {
  return `RUN set -eux; \\
    if [ "$(uname -m)" != x86_64 ]; then echo 'Native browser artifacts are not verified for this architecture' > /etc/openbot-native-browser-unavailable; exit 0; fi; \\
    apt-get update; \\
    curl -fsSL 'https://deb.debian.org/debian-security/pool/updates/main/n/nss/libnss3_3.87.1-1+deb12u4_amd64.deb' -o /tmp/openbot-nss.deb; \\
    echo '666bce4768414a6a79d2dacb1549f922cedb1facd373790a477e12739878284e  /tmp/openbot-nss.deb' | sha256sum -c -; \\
    curl -fsSL 'https://deb.debian.org/debian-security/pool/updates/main/b/brotli/libbrotli1_1.0.9-2+deb12u1_amd64.deb' -o /tmp/openbot-brotli.deb; \\
    echo 'e27b3d655fa6fadd7a56f706687e94573c0af68b7d6df394a32a381a3a6c6d8b  /tmp/openbot-brotli.deb' | sha256sum -c -; \\
    apt-get install -y --no-install-recommends socat sqlite3 libxkbcommon0 libxcb-cursor0 /tmp/openbot-nss.deb /tmp/openbot-brotli.deb; \\
    rm /tmp/openbot-nss.deb /tmp/openbot-brotli.deb; \\
    rm -rf /var/lib/apt/lists/*; \\
    /opt/venv/bin/python -m venv /opt/openbot-browser; \\
    printf '%s' '${Buffer.from(NATIVE_REQUIREMENTS).toString("base64")}' | base64 -d > /tmp/openbot-browser-requirements; \\
    head -n 2 /tmp/openbot-browser-requirements > /tmp/openbot-browser-build-requirements; \\
    /opt/openbot-browser/bin/pip install --no-cache-dir --require-hashes --no-deps -r /tmp/openbot-browser-build-requirements; \\
    /opt/openbot-browser/bin/pip install --no-cache-dir --require-hashes --no-build-isolation -r /tmp/openbot-browser-requirements; \\
    rm /tmp/openbot-browser-build-requirements; \\
    rm /tmp/openbot-browser-requirements; \\
    ln -s /opt/openbot-browser/bin/qutebrowser /usr/local/bin/qutebrowser; \\
    curl -fsSL 'https://github.com/h4ckf0r0day/obscura/releases/download/v0.2.8/obscura-x86_64-linux.tar.gz' -o /tmp/obscura.tar.gz; \\
    echo 'f651a7f478affbc386d2b1a64b8583893b7d81760fb00de7b1ce75a7f8c244ec  /tmp/obscura.tar.gz' | sha256sum -c -; \\
    install -d /usr/local/libexec/openbot /usr/local/share/licenses/obscura; \\
    tar -xzf /tmp/obscura.tar.gz -C /usr/local/libexec/openbot; \\
    echo '5d12335cce2dcee0d70c890210108f71d1ff283fd6698f772d3a796bc448807c  /usr/local/libexec/openbot/obscura' | sha256sum -c -; \\
    echo '89eb5d3e4edb2e8ac048972e31bd2cbeaf753341a1e3491f7ff7f173e0e38179  /usr/local/libexec/openbot/obscura-worker' | sha256sum -c -; \\
    chmod 0755 /usr/local/libexec/openbot/obscura /usr/local/libexec/openbot/obscura-worker; \\
    rm /tmp/obscura.tar.gz; \\
    curl -fsSL 'https://raw.githubusercontent.com/h4ckf0r0day/obscura/2a79d28c6cca58949a96f54c859be32d075ee3e2/LICENSE' -o /usr/local/share/licenses/obscura/LICENSE; \\
    echo '50e6751797c50dedd75ef1b8a0d9e42f5f8472e9fbce91f34718e9f97b0c780a  /usr/local/share/licenses/obscura/LICENSE' | sha256sum -c -; \\
    ${[
      ["crates/obscura-render/assets/LICENSE-NOTO-COLOR-EMOJI.txt", "6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2"],
      ["vendor/cosmic-text/LICENSE-APACHE", "000b4962e6b27176a0ff89cce4be555b16472cafb5671eb2804a8fdac6854793"],
      ["vendor/cosmic-text/LICENSE-MIT", "95557bafe728379e206f3b6d4aceeaa054d271c71d722411a6222e2dec01138c"],
      ["vendor/cosmic-text/fonts/NotoSans-LICENSE", "9dcf4c49c17873ab93ee242ca9c5ca4f28a39e4bf17061cac8d63ad004c09744"],
      ["vendor/taffy/LICENSE", "f97daf1a0124413dccf399a4e6626b4b74acd05282f80b6d64ac82225650b77a"],
      ["vendor/wreq-util/LICENSE", "144121bc6a6fc275dbee2d94c52806bbb1c74073f6e76334fb5cc14529c21644"],
    ].map(([path, sha]) => {
      const file = path.replaceAll("/", "_");
      return `curl -fsSL 'https://raw.githubusercontent.com/h4ckf0r0day/obscura/2a79d28c6cca58949a96f54c859be32d075ee3e2/${path}' -o /usr/local/share/licenses/obscura/${file}; \\\n    echo '${sha}  /usr/local/share/licenses/obscura/${file}' | sha256sum -c -;`;
    }).join(" \\\n    ")} \\
    install -d -m 0755 /etc/qutebrowser; \\
    printf '%s\\n' \\
      'config.load_autoconfig(False)' \\
      'c.qt.args = ["no-sandbox", "disable-dev-shm-usage"]' \\
      'c.content.headers.user_agent = "${SHARED_BROWSER_UA}"' \\
      'c.colors.hints.bg = "#FFD600"' \\
      'c.colors.hints.fg = "#000000"' \\
      'c.colors.hints.match.fg = "#D50000"' \\
      'c.content.cookies.store = True' \\
      'c.auto_save.session = True' \\
      > /etc/qutebrowser/config.py
RUN set -eux; \\
    apt-get update; \\
    apt-get install -y --no-install-recommends socat; \\
    if [ "$(uname -m)" != x86_64 ]; then rm -rf /var/lib/apt/lists/*; exit 0; fi; \\
    apt-get install -y --no-install-recommends libegl1 libxkbcommon-x11-0 libxcb-icccm4 libxcb-keysyms1 libxcb-xkb1; \\
    rm -rf /var/lib/apt/lists/*; \\
    /opt/openbot-browser/bin/python -c 'from PyQt6 import QtWidgets, QtWebEngineCore'
${obscuraNoticePayloads().map(({ file, sha256, gzipBase64 }) => {
  const destination = `/usr/local/share/licenses/obscura/${file}`;
  const script = `set -eu; install -d -m 0755 /usr/local/share/licenses/obscura; printf '%s' "$@" | base64 -d | gzip -d > ${destination}; echo '${sha256}  ${destination}' | sha256sum -c -; chmod 0644 ${destination}`;
  const args = ["/bin/sh", "-c", script, "openbot-obscura-notices", ...(gzipBase64.match(/.{1,32768}/g) ?? [])];
  return `RUN [${args.map(value => JSON.stringify(value)).join(", \\\n    ")}]`;
}).join("\n")}`;
}

/** Both Linux wheels are exact-version and SHA-256 verified. The first RUN rejects a defective base: some published ARM64
 * upstream layers shipped zero-byte OpenSSL libraries ("curl: error while loading shared libraries … file too short"). */
export function managedImageDockerfile(): string {
  return `FROM ${BASE_IMAGE}
USER root
RUN set -eux; \\
    arch="$(uname -m)"; \\
    case "$arch" in \\
      x86_64) wheel_url='${LINUX_WHEELS.x86_64.url}'; wheel_sha='${LINUX_WHEELS.x86_64.sha256}'; wheel_path='/tmp/cua_driver-${CUA_DRIVER_VERSION}-py3-none-manylinux_2_31_x86_64.whl'; lib_triplet='x86_64-linux-gnu' ;; \\
      aarch64|arm64) wheel_url='${LINUX_WHEELS.aarch64.url}'; wheel_sha='${LINUX_WHEELS.aarch64.sha256}'; wheel_path='/tmp/cua_driver-${CUA_DRIVER_VERSION}-py3-none-manylinux_2_31_aarch64.whl'; lib_triplet='aarch64-linux-gnu' ;; \\
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \\
    esac; \\
    for ssl_lib in "/lib/$lib_triplet/libssl.so.3" "/lib/$lib_triplet/libcrypto.so.3"; do \\
      if [ -e "$ssl_lib" ] && [ ! -s "$ssl_lib" ]; then \\
        echo "pinned base image is defective on $arch: $ssl_lib is zero bytes, so curl cannot start — re-pull or replace the base image instead of debugging the wheel download" >&2; \\
        exit 1; \\
      fi; \\
    done; \\
    curl -fsSL "$wheel_url" -o "$wheel_path"; \\
    echo "$wheel_sha  $wheel_path" | sha256sum -c -; \\
    /opt/venv/bin/python -m pip install --no-cache-dir --force-reinstall --no-deps "$wheel_path"; \\
    rm -f "$wheel_path"; \\
    driver_bin="$(find /opt/venv/lib -path '*/cua_driver/bin/cua-driver' -type f -print -quit)"; \\
    test -n "$driver_bin"; \\
    install -D -m 0755 "$driver_bin" ${CUA_EXECUTABLE}; \\
    install -d -o cua -g cua -m 0700 ${VM_WORKSPACE_GUEST}; \\
    test "$(${CUA_EXECUTABLE} --version)" = "cua-driver ${CUA_DRIVER_VERSION}"
# Install before XFCE starts so the panel and window manager see the font too.
# Noto Sans CJK JP is distributed under the SIL Open Font License 1.1.
RUN set -eux; \\
    install -d -m 0755 /usr/local/share/fonts; \\
    curl -fsSL 'https://raw.githubusercontent.com/notofonts/noto-cjk/165c01b46ea533872e002e0785ff17e44f6d97d8/Sans/OTF/Japanese/NotoSansCJKjp-Regular.otf' -o /usr/local/share/fonts/NotoSansCJKjp-Regular.otf; \\
    echo '68a3fc98800b2a27b371f2fb79991daf3633bd89309d4ffaa6946fd587f375b5  /usr/local/share/fonts/NotoSansCJKjp-Regular.otf' | sha256sum -c -; \\
    chmod 0644 /usr/local/share/fonts/NotoSansCJKjp-Regular.otf; \\
    install -d -m 0755 /usr/local/share/licenses/noto-cjk; \\
    curl -fsSL 'https://raw.githubusercontent.com/notofonts/noto-cjk/165c01b46ea533872e002e0785ff17e44f6d97d8/LICENSE' -o /usr/local/share/licenses/noto-cjk/OFL.txt; \\
    echo '6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2  /usr/local/share/licenses/noto-cjk/OFL.txt' | sha256sum -c -; \\
    fc-cache -f
${nativeBrowserDockerfile()}
RUN ${JSON.stringify(["/bin/sh", "-c", DESKTOP_BROWSER_SETUP, "openbot-desktop-browser", "/home/cua", "/usr/share/xfce4/helpers", "/usr/local/bin/qutebrowser"])}
RUN chown -R cua:cua /home/cua/.config /home/cua/.local
${workspacePreparationDockerfile(VM_WORKSPACE_GUEST)}
# A bot's own desktop: a 200 ms (not 800) watch for windows an action opens still sees Firefox popups; no cursor glide; plain logs.
RUN printf '%s\\n' \\
      '#!/bin/sh' \\
      '/usr/local/bin/prepare-openmausbot-workspace.sh' \\
      'attempt=0' \\
      'until DISPLAY=:1 xset q >/dev/null 2>&1; do' \\
      '  attempt=$((attempt + 1))' \\
      '  if [ "$attempt" -ge 45 ]; then echo "X display :1 did not become ready within 45 seconds" >&2; exit 1; fi' \\
      '  sleep 1' \\
      'done' \\
      'exec env CUA_DRIVER_INSTALL_CHANNEL=python_package CUA_DRIVER_RS_TELEMETRY_ENABLED=0 CUA_DRIVER_WINDOW_CHANGE_TIMEOUT_MS=200 NO_COLOR=1 ${CUA_EXECUTABLE} serve --socket ${CUA_SOCKET} --permission-mode standard --cursor-reduced-motion on' \\
      > /usr/local/bin/start-openmausbot-cua-driver.sh \\
    && chmod 0755 /usr/local/bin/start-openmausbot-cua-driver.sh
RUN printf '%s\\n' \\
      '' \\
      '[program:openmausbot-cua-driver]' \\
      'command=/usr/local/bin/start-openmausbot-cua-driver.sh' \\
      'user=cua' \\
      'environment=HOME="/home/cua",USER="cua",DISPLAY=":1"' \\
      'autorestart=true' \\
      'startsecs=2' \\
      'stdout_logfile=/var/log/supervisor/cua-driver.log' \\
      'stderr_logfile=/var/log/supervisor/cua-driver.error.log' \\
      'priority=30' \\
      >> /etc/supervisor/supervisord.conf
LABEL ${OPENBOT_MANAGED_LABEL}="1" \\
      ${OPENBOT_DRIVER_LABEL}="${CUA_DRIVER_VERSION}" \\
      ${OPENBOT_BASE_IMAGE_LABEL}="${BASE_IMAGE_DIGEST}" \\
      ${OPENBOT_IMAGE_LAYER_LABEL}="${IMAGE_LAYER_VERSION}"
`;
}
