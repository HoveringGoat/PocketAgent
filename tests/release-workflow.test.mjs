import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const workflowPath = new URL('../.github/workflows/release.yml', import.meta.url);
const buildAndroidPath = new URL('../scripts/Build-Android.ps1', import.meta.url);
const workflow = await readFile(workflowPath, 'utf8');
const buildAndroid = await readFile(buildAndroidPath, 'utf8');

test('release workflow is manually dispatched per platform and version', () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /type: choice/);
  assert.match(workflow, /- Desktop/);
  assert.match(workflow, /- Android/);
  assert.match(workflow, /version:/);
  assert.match(workflow, /contents: write/);
  assert.match(workflow, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.doesNotMatch(workflow, /-CommitChanges/);
});

test('Android release secrets are scoped to the protected environment', () => {
  assert.match(workflow, /environment:\s+name: release/);
  assert.match(
    workflow,
    /POCKETAGENT_ANDROID_KEYSTORE_B64: \$\{\{ secrets\.ANDROID_KEYSTORE_B64 \}\}/,
  );
  assert.match(
    workflow,
    /POCKETAGENT_ANDROID_SIGNING_PASSWORD: \$\{\{ secrets\.ANDROID_KEYSTORE_PASSWORD \}\}/,
  );
  assert.match(workflow, /-CiSigning -Publish/);
});

test('CI signing material is temporary and cleaned after signing', () => {
  assert.match(buildAndroid, /\[switch\]\$CiSigning/);
  assert.match(buildAndroid, /POCKETAGENT_ANDROID_KEYSTORE_B64/);
  assert.match(buildAndroid, /POCKETAGENT_ANDROID_SIGNING_PASSWORD/);
  assert.match(
    buildAndroid,
    /Remove-Item -LiteralPath \$temporarySigningDirectory -Recurse -Force/,
  );
});
