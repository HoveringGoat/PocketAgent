import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const workflowPath = new URL('../.github/workflows/release.yml', import.meta.url);
const buildAndroidPath = new URL('../scripts/Build-Android.ps1', import.meta.url);
const workflow = await readFile(workflowPath, 'utf8');
const buildAndroid = await readFile(buildAndroidPath, 'utf8');
const [, desktopJob, androidJob] = workflow.split(/^  (?:desktop|android):\r?$/m);

test('release workflow is manually dispatched per platform and resolves its version', () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /type: choice/);
  assert.match(workflow, /- Desktop/);
  assert.match(workflow, /- Android/);
  assert.doesNotMatch(workflow, /inputs\.version/);
  assert.doesNotMatch(workflow, /^      version:/m);
  assert.match(workflow, /group: pocketagent-release-\$\{\{ inputs\.target \}\}/);
  assert.doesNotMatch(workflow, /group: pocketagent-release-\$\{\{ inputs\.target \}\}-\$\{\{ github\.ref_name \}\}/);
  assert.match(desktopJob, /Release\.ps1 -Target Desktop -Publish -Clean/);
  assert.match(androidJob, /Release\.ps1 -Target Android -CiSigning -Publish -Clean/);
  assert.match(workflow, /contents: write/);
  assert.match(workflow, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.doesNotMatch(workflow, /-CommitChanges/);
});

test('each platform uses its own protected release environment', () => {
  assert.match(desktopJob, /environment:\s+name: windows-release\b/);
  assert.match(androidJob, /environment:\s+name: release\b/);
  assert.doesNotMatch(desktopJob, /secrets\.ANDROID_/);
});

test('Android release secrets are scoped to the protected environment', () => {
  assert.match(
    androidJob,
    /POCKETAGENT_ANDROID_KEYSTORE_B64: \$\{\{ secrets\.ANDROID_KEYSTORE_B64 \}\}/,
  );
  assert.match(
    androidJob,
    /POCKETAGENT_ANDROID_SIGNING_PASSWORD: \$\{\{ secrets\.ANDROID_KEYSTORE_PASSWORD \}\}/,
  );
  assert.match(androidJob, /-CiSigning -Publish/);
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
