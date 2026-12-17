import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const workflow = readFileSync(path.resolve(process.cwd(), '.github/workflows/ci.yml'), 'utf8');

function getJobBlock(jobName: string): string {
    const header = new RegExp(`^  ${jobName}:\\s*$`, 'mu');
    const start = workflow.search(header);
    expect(start).toBeGreaterThanOrEqual(0);
    const remaining = workflow.slice(start + 1);
    const nextJobOffset = remaining.search(/^  [a-z0-9_-]+:\s*$/mu);
    return nextJobOffset < 0
        ? workflow.slice(start)
        : workflow.slice(start, start + 1 + nextJobOffset);
}

function position(block: string, fragment: string): number {
    const index = block.indexOf(fragment);
    expect(index).toBeGreaterThanOrEqual(0);
    return index;
}

function getStep(block: string, name: string): string {
    const step = block.split(/^      - /mu).find((part) => part.split('\n')[0] === `name: ${name}`);
    if (step === undefined) throw new Error(`Missing workflow step: ${name}`);
    return step;
}

function getMultilineRun(step: string): string {
    const marker = '        run: |\n';
    const start = step.indexOf(marker);
    if (start < 0) throw new Error('Expected a multiline workflow run step');
    return step.slice(start + marker.length).trimEnd().split('\n').map((line) => {
        if (line !== '' && !line.startsWith('          ')) throw new Error('Invalid run indentation');
        return line.slice(10);
    }).join('\n');
}

const buildJob = getJobBlock('build');
const packageWebosJob = getJobBlock('package-webos');
const testJob = getJobBlock('test');
const lintJob = getJobBlock('lint');

describe('release candidate CI contract', () => {
    it('pins every external action to an immutable full commit SHA', () => {
        const actionReferences = Array.from(
            workflow.matchAll(/^\s*-?\s*uses:\s+([^\s#]+)(?:\s+#.*)?$/gmu),
            (match): string => {
                const reference = match[1];
                if (!reference) throw new Error('Matched action reference was empty');
                return reference;
            }
        );
        expect(actionReferences.length).toBeGreaterThan(0);
        for (const reference of actionReferences) {
            const [repository, sha, unexpectedPart] = reference.split('@');
            expect(unexpectedPart).toBeUndefined();
            expect(repository).toMatch(/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/iu);
            expect(sha).toHaveLength(40);
            expect(sha).toMatch(/^[a-f0-9]+$/u);
        }
    });

    it('produces one lean analyzed candidate and verifies it before artifact transfer', () => {
        expect(buildJob.match(/run: npm run build:analyze\s*$/gmu)).toHaveLength(1);
        expect(buildJob).not.toMatch(/run: npm run build\s*$/gmu);
        expect(position(buildJob, 'run: npm run build:analyze')).toBeLessThan(position(buildJob, 'run: npm run verify:bundle -- --skip-build'));
        expect(position(buildJob, 'run: npm run verify:bundle -- --skip-build')).toBeLessThan(position(buildJob, 'run: rm dist/bundle-stats.json'));
        expect(position(buildJob, 'run: rm dist/bundle-stats.json')).toBeLessThan(position(buildJob, 'id: verify-candidate'));
        expect(position(buildJob, 'id: verify-candidate')).toBeLessThan(position(buildJob, 'name: lean-candidate'));
        expect(buildJob).toContain('include-hidden-files: true');
        expect(getStep(buildJob, 'Verify final release candidate')).toContain('id: verify-candidate');
    });

    it('transfers the exact candidate and makes package production required', () => {
        expect(buildJob.match(/name: lean-candidate/gmu)).toHaveLength(1);
        expect(packageWebosJob.match(/name: lean-candidate/gmu)).toHaveLength(1);
        expect(buildJob).toContain('candidate-digest: ${{ steps.verify-candidate.outputs.digest }}');
        expect(getStep(packageWebosJob, 'Verify downloaded release candidate')).toContain(
            "--expected-digest '${{ needs.build.outputs.candidate-digest }}'"
        );
        expect(position(packageWebosJob, 'name: Download build artifacts')).toBeLessThan(
            position(packageWebosJob, 'name: Verify downloaded release candidate')
        );
        expect(position(packageWebosJob, 'name: Verify downloaded release candidate')).toBeLessThan(
            position(packageWebosJob, 'name: Package for webOS')
        );
        expect(packageWebosJob).toContain('npm install -g @webos-tools/cli@3.2.5');
        expect(packageWebosJob).toContain('run: command -v ares-package');
        expect(packageWebosJob).toContain('run: npm run package:webos:dist');
        expect(packageWebosJob).toContain('timeout-minutes: 10');
        expect(packageWebosJob).toContain('path: packages/*.ipk');
        expect(packageWebosJob).toContain('if-no-files-found: error');
        expect(`${buildJob}\n${packageWebosJob}`).not.toMatch(/hashFiles|Skipping packaging|WARNING: Failed/iu);
    });

    (process.platform === 'win32' ? it.skip : it)(
        'publishes the verified digest once and publishes nothing when verification fails',
        () => {
            const root = mkdtempSync(path.join(os.tmpdir(), 'lineup-ci-candidate-'));
            try {
                const dist = path.join(root, 'dist');
                const tools = path.join(root, 'tools');
                const output = path.join(root, 'github-output');
                const bin = path.join(root, 'bin');
                const invocations = path.join(root, 'node-invocations');
                mkdirSync(dist);
                mkdirSync(tools);
                mkdirSync(bin);
                const nodeShim = path.join(bin, 'node');
                writeFileSync(nodeShim, '#!/bin/sh\nprintf "%s\\n" "$@" >> "$NODE_INVOCATIONS"\nexec "$REAL_NODE" "$@"\n');
                chmodSync(nodeShim, 0o755);
                const verifier = 'verify-release-candidate.mjs';
                copyFileSync(path.resolve('tools', verifier), path.join(tools, verifier));
                writeFileSync(path.join(dist, 'appinfo.json'), JSON.stringify({
                    id: 'com.lineup.app', version: '1.0.0', main: 'index.html',
                }));
                writeFileSync(path.join(dist, 'index.html'), '<script src="app.js"></script>');
                writeFileSync(path.join(dist, 'app.js'), 'console.log("lean");');

                const script = getMultilineRun(getStep(buildJob, 'Verify final release candidate'));
                const runStep = (): ReturnType<typeof spawnSync> => spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
                    cwd: root,
                    env: {
                        ...process.env,
                        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
                        GITHUB_OUTPUT: output,
                        NODE_INVOCATIONS: invocations,
                        REAL_NODE: process.execPath,
                    },
                    encoding: 'utf8',
                    timeout: 10_000,
                });
                const expectOneVerification = (): void => {
                    const args = readFileSync(invocations, 'utf8').trim().split('\n');
                    expect(args).toHaveLength(2);
                    expect(path.basename(args[0] ?? '')).toBe(verifier);
                    expect(args[1]).toBe('--digest-only');
                };
                const expected = spawnSync(process.execPath, [path.join('tools', verifier), '--digest-only'], {
                    cwd: root, encoding: 'utf8', timeout: 10_000,
                });
                expect(expected.status).toBe(0);
                expect(expected.stdout.trim()).toMatch(/^[a-f0-9]{64}$/u);
                const valid = runStep();
                expect(valid.status).toBe(0);
                expect(readFileSync(output, 'utf8')).toBe(`digest=${expected.stdout.trim()}\n`);
                expectOneVerification();

                rmSync(output);
                rmSync(invocations);
                writeFileSync(path.join(dist, 'bundle-stats.json'), '{}');
                const invalid = runStep();
                expect(invalid.status).not.toBeNull();
                expect(invalid.status).not.toBe(0);
                expect(String(invalid.stderr)).toMatch(/analyzer metadata/iu);
                expect(existsSync(output)).toBe(false);
                expectOneVerification();
            } finally {
                rmSync(root, { recursive: true, force: true });
            }
        }
    );

    it('runs every accepted missing gate on Node 24', () => {
        for (const command of [
            'npm run test:tools',
            'npm run verify:maintainability',
            'npm run verify:bundle -- --skip-build',
        ]) {
            const owningJob = command === 'npm run verify:maintainability' ? lintJob
                : command === 'npm run test:tools' ? testJob
                    : buildJob;
            expect(owningJob).toContain(command);
        }
        expect(`${lintJob}\n${testJob}`.match(/if: matrix\.node-version == '24\.14\.0'/gmu)?.length).toBeGreaterThanOrEqual(4);
    });

    it('runs the package CLI regression suite on a real Windows runner', () => {
        const windowsJob = getJobBlock('package-tools-windows');
        expect(windowsJob).toContain('runs-on: windows-latest');
        expect(windowsJob).toContain('src/__tests__/tools/packageWebos.test.ts');
    });
});
