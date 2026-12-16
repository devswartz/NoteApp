# State (worker b8b15a7a), 2026-12-16
Branch casa/b8b15a7a-linux-uno-ci-on-rewrite (pushed). NOT merged into rewrite/native yet.
Done: Step 1 (linux.yml triggers rewrite/native + shared paths); licences.yml cargo-deny as binary (green run 49900074775);
AppSettings folder -> LinuxPaths.DataDir (#if NV_LINUX); parity.sh + parity-compare.py + parity job in linux.yml; Xvfb 1280x900.
Baseline Linux run 49897870283 green. Linux run with parity shots: 49902311066 green (artifact linux-look-screenshots).
Pending: Windows run 49898610559 (look shots + UI tests, artifact windows-look-screenshots, baseline before my AppSettings change - need a re-run after).
Next: dispatch linux.yml with -f windows_run_id=<windows run>, view pairs, fix Canvas page drift (boxes bunched low, line pitch), re-run Windows look+UI tests to show identical, copy pairs to .casa-out/linux-parity/, merge-tree check, merge into rewrite/native when Windows/Linux/Licences green, report.
