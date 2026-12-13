"""Builds dist/Rostr.msix for the Microsoft Store from dist/Rostr.exe (run `npm run build` first).
Run: python tools/make_msix.py

Identity values come from Partner Center (Product identity page) and live in
tools/store-identity.json. The Store signs the package, so this one is unsigned.
The Store copy runs from WindowsApps: server/store.js sees that and turns off
Rostr's own installer and updater, because the Store handles both.
"""
import json, pathlib, shutil, subprocess, sys
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
PKG = ROOT / 'build' / 'msix'
OUT = ROOT / 'dist' / 'Rostr.msix'
SDK = next(iter(sorted(pathlib.Path('C:/Program Files (x86)/Windows Kits/10/bin').glob('10.*/x64/makeappx.exe'), reverse=True)), None)
if not SDK: sys.exit('makeappx.exe not found (install the Windows SDK)')
exe = ROOT / 'dist' / 'Rostr.exe'
if not exe.exists(): sys.exit('dist/Rostr.exe missing: run npm run build')

ident = json.loads((ROOT / 'tools' / 'store-identity.json').read_text(encoding='utf-8'))
NAME, PUBLISHER, PUB_DISPLAY = ident['name'], ident['publisher'], ident['publisher_display']
if 'TODO' in NAME or 'TODO' in PUBLISHER:
    sys.exit('Fill tools/store-identity.json from Partner Center first (Product identity page).')
VERSION = json.loads((ROOT / 'package.json').read_text())['version'] + '.0'  # MSIX needs 4 parts; Store reserves last part as 0

shutil.rmtree(PKG, ignore_errors=True)
(PKG / 'Assets').mkdir(parents=True)
shutil.copy(exe, PKG / 'Rostr.exe')

icon = Image.open(ROOT / 'assets' / 'store-icon.png').convert('RGBA')
def logo(name, w, h, pad=0.1):
    im = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    s = int(min(w, h) * (1 - 2 * pad))
    m = icon.resize((s, s), Image.LANCZOS)
    im.paste(m, ((w - s) // 2, (h - s) // 2), m)
    im.save(PKG / 'Assets' / name)
logo('StoreLogo.png', 50, 50, 0.05)
logo('Square44x44Logo.png', 44, 44, 0.05)
logo('Square150x150Logo.png', 150, 150)
logo('Wide310x150Logo.png', 310, 150, 0.08)
logo('Square44x44Logo.targetsize-44_altform-unplated.png', 44, 44, 0.05)

(PKG / 'AppxManifest.xml').write_text(f'''<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap rescap">
  <Identity Name="{NAME}" Publisher="{PUBLISHER}" Version="{VERSION}" ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>Rostr</DisplayName>
    <PublisherDisplayName>{PUB_DISPLAY}</PublisherDisplayName>
    <Logo>Assets\\StoreLogo.png</Logo>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>
  <Resources><Resource Language="en-us" /></Resources>
  <Applications>
    <Application Id="Rostr" Executable="Rostr.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="Rostr" Description="Manpower management for your team"
        BackgroundColor="transparent" Square150x150Logo="Assets\\Square150x150Logo.png" Square44x44Logo="Assets\\Square44x44Logo.png">
        <uap:DefaultTile Wide310x150Logo="Assets\\Wide310x150Logo.png" />
      </uap:VisualElements>
    </Application>
  </Applications>
  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
  </Capabilities>
</Package>
''', encoding='utf-8')

OUT.unlink(missing_ok=True)
subprocess.run([str(SDK), 'pack', '/d', str(PKG), '/p', str(OUT), '/o'], check=True)
print('Built', OUT, round(OUT.stat().st_size / 1048576), 'MB')
