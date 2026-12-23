# Vendor documentation full of example tokens

For a source with a `vendor-docs/` folder of saved API docs whose example keys
trip the secret scan on every run. `allowSecrets` patterns are relative to the
source folder; matching files are archived unscanned and each run lists them.
Not for files you write yourself: there, put `vefkit-allow` on the one line
that is a false positive, so the rest of the file is still scanned.
