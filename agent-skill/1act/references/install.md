# Install or update 1Act

Read this only when `1act` is not found, `1act docs` fails, or the user asks to install/update 1Act.

1. Run the install script in this skill (macOS only; idempotent):

   ```bash
   sh <this skill dir>/scripts/install.sh            # install, or open if already installed
   sh <this skill dir>/scripts/install.sh --update   # pull the latest source and rebuild
   ```

   It clones github.com/insogao/1act to `~/.1act/src`, builds and signs `~/.1act/1Act.app`, and opens its setup window. It needs git, swiftc (Xcode Command Line Tools) and Node.js 20+; if one is missing it says how to get it.

2. The setup window asks the user for macOS Accessibility and Screen Recording (only the user can grant these) and connects the 1Act Chrome extension. Its "复制提示词 · 让 AI 安装" button gives you a prompt to install the extension and turn on Allow User Scripts in the background.

3. Confirm:

   ```bash
   command -v 1act || export PATH="$HOME/.local/bin:$PATH"
   1act doctor
   ```

   Ready when Accessibility/Screen Rec are GRANTED, Chrome Extension is CONNECTED and Chrome User Scripts is ENABLED. Then return to the user's original task with `1act docs`.
