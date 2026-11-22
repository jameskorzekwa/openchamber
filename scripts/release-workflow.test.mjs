import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import yaml from 'yaml';

const readWorkflow = (name) => yaml.parse(fs.readFileSync(fileURLToPath(new URL(`../.github/workflows/${name}`, import.meta.url)), 'utf8'));
const workflow = readWorkflow('release.yml');
const canary = readWorkflow('canary.yml');
const sharedWeb = readWorkflow('build-shared-web.yml');

test('fork bundle assembly requires both native web builds and fails on missing artifacts', () => {
  const assembly = workflow.jobs['assemble-web-bundle'];
  assert.deepEqual(assembly.needs, ['metadata', 'validate-release', 'validate-release-linux']);
  // With no explicit condition, Actions applies success() to every dependency.
  // Unlike upstream's partial Electron manifests, schema 2 needs both targets.
  assert.equal(assembly.if, undefined);
  assert.notEqual(assembly['continue-on-error'], true);
  for (const name of assembly.needs) {
    assert.notEqual(workflow.jobs[name]['continue-on-error'], true);
  }
  for (const step of assembly.steps) {
    assert.equal(step.if, undefined);
    assert.notEqual(step['continue-on-error'], true);
  }
  const downloads = assembly.steps.filter((step) => step.uses?.startsWith('actions/download-artifact@'));
  assert.deepEqual(downloads.map((step) => step.with.name), [
    'channel-release-target-${{ needs.metadata.outputs.release_tag }}-darwin-arm64-abi137',
    'channel-release-target-${{ needs.metadata.outputs.release_tag }}-linux-x64-abi137',
  ]);
  const upload = assembly.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(upload.with['if-no-files-found'], 'error');
});

test('fork publication rejects every unsuccessful prerequisite and untrusted workflow context', () => {
  const publish = workflow.jobs.publish;
  const prerequisites = ['metadata', 'validate-release', 'validate-release-linux', 'assemble-web-bundle', 'build-desktop'];
  assert.deepEqual(publish.needs, prerequisites);
  assert.equal(publish.environment, 'j2k-release');
  assert.equal(publish.permissions.contents, 'write');

  // Evaluate the actual condition over a result matrix. GitHub permits hyphens
  // in property names, so translate only those accesses for JavaScript.
  const condition = publish.if.replace(/needs\.([\w-]+)\.result/g, 'needs["$1"].result');
  const trusted = {
    repository: 'fixture/openchamber',
    workflow_ref: 'fixture/openchamber/.github/workflows/release.yml@refs/heads/j2k/current',
    event_name: 'workflow_run',
    ref: 'refs/heads/j2k/current',
  };
  function eligible(results = {}, context = {}) {
    return runInNewContext(condition, {
      needs: Object.fromEntries(prerequisites.map((name) => [name, { result: results[name] ?? 'success' }])),
      github: { ...trusted, ...context },
      format: (template, ...values) => template.replace(/\{(\d+)\}/g, (_, index) => values[index]),
    }, { timeout: 1000 });
  }
  assert.equal(eligible(), true);
  assert.equal(eligible({}, { event_name: 'workflow_dispatch' }), true);
  for (const name of prerequisites) {
    for (const result of ['failure', 'cancelled', 'skipped']) {
      assert.equal(eligible({ [name]: result }), false, `${name}: ${result} must block publication`);
    }
  }
  assert.equal(eligible({}, { workflow_ref: 'fixture/openchamber/.github/workflows/release.yml@refs/heads/j2k/v2.1.0' }), false);
  assert.equal(eligible({}, { event_name: 'workflow_dispatch', ref: 'refs/heads/j2k/v2.1.0' }), false);
});

const needsOf = (job) => [job.needs ?? []].flat();
const stepIndex = (job, matches) => job.steps.findIndex(matches);

test('Windows and Linux builds start beside the shared web build and wait for it before using it', () => {
  // await-shared-web looks the producer up by the name GitHub gives it: caller job / called job.
  const { inputs } = yaml.parse(fs.readFileSync(fileURLToPath(new URL('../.github/actions/await-shared-web/action.yml', import.meta.url)), 'utf8'));
  assert.equal(inputs.job_name.default, `shared-web / ${Object.keys(sharedWeb.jobs)[0]}`);

  const builds = [
    [workflow, 'build-desktop-electron-windows'], [workflow, 'build-desktop-electron-linux'],
    [canary, 'build-windows'], [canary, 'build-linux'],
  ];
  for (const [{ jobs }, name] of builds) {
    const job = jobs[name];
    assert.ok(jobs['shared-web'], name);
    assert.ok(!needsOf(job).includes('shared-web'), name);
    assert.deepEqual(needsOf(jobs['shared-web']), needsOf(job), name);
    assert.equal(job.permissions.actions, 'read', name);
    const restored = stepIndex(job, (step) => step.uses === './.github/actions/await-shared-web');
    const staged = stepIndex(job, (step) => step.run?.includes('build:web-assets'));
    assert.ok(restored >= 0 && restored < staged, name);
  }
});

test('nothing is published before every platform is built', () => {
  const upstream = (jobs, name, seen = new Set()) => {
    for (const need of needsOf(jobs[name])) if (!seen.has(need)) upstream(jobs, need, seen.add(need));
    return seen;
  };
  const release = upstream(workflow.jobs, 'finalize-release');
  for (const name of ['build-desktop-electron-macos', 'build-desktop-electron-windows', 'build-desktop-electron-linux', 'publish-npm', 'shared-web']) assert.ok(release.has(name), name);
  const night = upstream(canary.jobs, 'publish');
  for (const name of ['build-macos', 'build-windows', 'build-linux', 'build-android', 'publish-npm']) assert.ok(night.has(name), name);
});

test('the cross-built Intel Mac app still runs before it is uploaded', () => {
  const job = workflow.jobs['build-desktop-electron-macos'];
  const intelNode = stepIndex(job, (step) => step.uses?.startsWith('actions/setup-node@') && step.with.architecture === 'x64');
  const verified = stepIndex(job, (step) => step.run?.includes('verify-opencode-server.mjs --packaged'));
  const uploaded = stepIndex(job, (step) => step.uses?.startsWith('softprops/action-gh-release@'));
  assert.ok(intelNode >= 0 && intelNode < verified && verified < uploaded);
});
