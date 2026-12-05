import { execFile } from 'node:child_process';
import { existsSync } from 'fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function validateYtDlp(ytldpPath) {
    return new Promise(resolve => {
        // Make sure YT-DLP exists
        try {
            if (!existsSync(ytldpPath)) {
                console.error(`Error: yt-dlp not found at path: ${ytldpPath}`);
                console.error('Please install yt-dlp or set the YTDLP_PATH environment variable.');
                process.exit(1); // Exit if the file doesn't exist
            }
            console.log(`Using yt-dlp found at: ${ytldpPath}`);
        } catch (err) {
            console.error(`Error checking for yt-dlp at ${ytldpPath}:`, err);
            process.exit(1);
        }

        // Attempt to run Version
        execFile(ytldpPath, ['--version'], (error, stdout, stderr) => {
            if (error) {
                console.error(`Error executing '${ytldpPath} --version':`);
                console.error(error);
                if (stderr) {
                    console.error('stderr:', stderr);
                }
                process.exit(1); // Exit if --version fails
            }

            console.log(`yt-dlp version check successful: ${stdout.trim()}`);
            resolve();
        });
    })
}

let lastUpdateAttempt = 0;

export function updateYtDlp(ytldpPath, channel = 'stable', minIntervalMs = 0) {
    return new Promise(resolve => {
        // Skip if we just tried, keeps the on-demand retry from hammering GitHub
        const sinceLastAttempt = Date.now() - lastUpdateAttempt;
        if (minIntervalMs && lastUpdateAttempt && sinceLastAttempt < minIntervalMs) {
            console.log(`Skipping yt-dlp update, last attempt was ${Math.round(sinceLastAttempt / 60000)}m ago`);
            resolve(false);
            return;
        }
        lastUpdateAttempt = Date.now();

        console.log(`Updating yt-dlp (channel: ${channel})`);
        execFile(ytldpPath, ['--update-to', channel], { timeout: 120 * 1000 }, (error, stdout, stderr) => {
            // Never fatal: no network, a rate limit or a read-only binary shouldn't take the service down
            if (error) {
                console.error(`Failed to update yt-dlp: ${(stderr || '').trim() || error.message}`);
                resolve(false);
                return;
            }

            const output = (stdout || '').trim();
            console.log(output);

            // Only report an actual version change, so the caller knows a retry is worth it
            resolve(!/is up to date/i.test(output));
        });
    })
}

/**
 * The audio track as a small mono mp3 (speech is all we need), or null when there is none or
 * it can't be had. Never throws: a recipe from the caption alone beats no recipe.
 *
 * @returns {Promise<{data: string, mimeType: string}|null>} base64 data
 */
export async function getAudio(ytldpPath, url) {
    const dir = await mkdtemp(join(tmpdir(), 'fetcher-'));
    try {
        await new Promise((resolve, reject) => {
            execFile(ytldpPath, [
                url,
                '--no-playlist', '--quiet', '--no-warnings',
                '-f', 'ba/b',
                '--max-filesize', '100M',
                '-x', '--audio-format', 'mp3', '--audio-quality', '9',
                '--postprocessor-args', 'ExtractAudio:-ac 1 -ar 16000',
                '-o', join(dir, 'audio.%(ext)s'),
            ], { timeout: 90 * 1000 }, (error, stdout, stderr) => {
                if (error) {
                    reject(new Error((stderr || error.message).trim()));
                    return;
                }
                resolve();
            });
        });

        const data = await readFile(join(dir, 'audio.mp3'));
        return { data: data.toString('base64'), mimeType: 'audio/mpeg' };
    } catch (error) {
        console.log(`=> No audio: ${error.message.split('\n')[0]}`);
        return null;
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

export function getVideoDetails(ytldpPath, url) {
    return new Promise((resolve, reject) => {
        // Using execFile is generally safer than exec as it doesn't spawn a shell
        execFile(ytldpPath, [url, '-j'], { maxBuffer: 10 * 1024 * 1024 }, async (error, stdout, stderr) => {
            // Handle possible error output
            if (error) {
                console.error(`Error executing yt-dlp for URL: ${url}`);
                console.error(error);
                if (stderr) {
                    console.error('stderr:', stderr.trim());
                }
                reject({
                    error: 'Failed to execute yt-dlp',
                    details: stderr || error.message
                });
                return;
            }

            // Otherwise should return JSON
            try {
                const videoInfo = JSON.parse(stdout);
                const description = videoInfo.description;

                if (description === undefined || description === null) {
                    console.warn(`Warning: No 'description' field found in yt-dlp output for ${url}`);
                }

                resolve(videoInfo);
            } catch (parseError) {
                console.error('Error parsing yt-dlp JSON output:', parseError);
                console.error('yt-dlp stdout:', stdout.substring(0, 500) + '...'); // Log beginning of output
                reject({ error: 'Failed to parse yt-dlp output' });
            }
        });
    })
}
