// Hook electron-builder : signe l'app macOS en ad-hoc (codesign -) pour éviter
// le blocage Gatekeeper « Apple ne peut pas confirmer… » sur les apps non notariées.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

exports.default = async function afterSign(context) {
  if (process.platform !== 'darwin') return;
  const appOutDir = context.appOutDir;
  const productName = context.packager.appInfo.productFilename;
  const appPath = path.join(appOutDir, `${productName}.app`);
  if (!fs.existsSync(appPath)) { console.log('afterSign: .app introuvable, ignoré'); return; }
  try {
    execSync(`codesign --force --deep --sign - "${appPath}"`, { stdio: 'inherit' });
    execSync(`codesign --verify --deep --strict "${appPath}"`, { stdio: 'inherit' });
    console.log(`✔ afterSign: ${productName}.app signé en ad-hoc`);
  } catch (e) {
    console.error('afterSign a échoué :', e.message);
    throw e;
  }
};
