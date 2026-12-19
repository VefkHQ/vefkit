# Records docs/demo.gif with VHS (https://github.com/charmbracelet/vhs).
#   npm run build && sh docs/demo-setup.sh && vhs docs/demo.tape
# Every line of output in the GIF comes from the current build running on the
# fake folder that docs/demo-setup.sh creates. Nothing is typed in by hand.
Output docs/demo.gif
Set Shell bash
Set FontSize 14
Set Width 1140
Set Height 580
Set Padding 24
Set TypingSpeed 30ms
Set Theme "Catppuccin Mocha"
Env HOME "/tmp/vefkit-demo"

# Hidden setup: PATH and a short prompt. `fix` is a three-line script from
# docs/demo-setup.sh that deletes the line with the fake token (sed -i differs
# between macOS and Linux, so it is wrapped).
Hide
Type "export PATH=$HOME/bin:$PATH PS1='$ '" Enter
Type "cd ~/my-archive && clear" Enter
Sleep 500ms
Show

Type "vefkit init ~/sessions" Sleep 300ms Enter
Sleep 1.5s
Type "vefkit archive" Sleep 300ms Enter
Sleep 4s
Type "echo $?" Sleep 200ms Enter
Sleep 1s
Type "fix ~/sessions/deploy.md   # delete the line with the token" Sleep 300ms Enter
Sleep 1s
Type "vefkit archive" Sleep 300ms Enter
Sleep 3s
Type "vefkit scan ~/exports" Sleep 300ms Enter
Sleep 3.5s
