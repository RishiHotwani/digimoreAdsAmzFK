import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractModelCode } from '../src/modules/products/model-code';
import { parseRetailCsv } from '../src/modules/retail/retail-parser';

describe('extractModelCode', () => {
  it.each([
    ['DIGIMORE 10W Voice Amplifier … Schools & Colleges (D-1200)', 'D-1200'],
    ['DIGIMORE 10W Wireless Voice Amplifier … (D-1200 WL)', 'D-1200 WL'],
    ['DIGIMORE Wireless Lavalier Microphone … Interview (D-460 lite)', 'D-460 LITE'],
    ['DIGIMORE Dual Wireless Lavalier … Interviews (D-460 Lite)', 'D-460 LITE'],
    ['DIGIMORE Wired Gooseneck … Public Speaking (D‑670)', 'D-670'], // non-breaking hyphen
    ['DIGIMORE Professional Audio Mixer … Home Studio(D-250PRO)', 'D-250 PRO'],
    ['DIGIMORE 7 Channel Audio Mixer … Karaoke (D-255 PRO)', 'D-255 PRO'],
    ['DIGIMORE PA Ceiling & Wall Speaker … PA Systems (DWS-6401K Black)', 'DWS-6401K'],
    ['DIGIMORE PA Ceiling & Wall Speaker … PA Systems (DWS-6401K White)', 'DWS-6401K'],
    ['Digimore Class-H Amplifier … DJ & Live (D-25A 2.0)', 'D-25A 2.0'],
    ['Digimore 400W … Installations (DA-300Xe)', 'DA-300XE'],
    ['DIGIMORE D-480 USB Plug & Play Conference Mic … (NOT A Speaker)', 'D-480'],
    ['DIGIMORE D-1070 Professional Dynamic Microphone | Cardioid', 'D-1070'],
    ['DIGIMORE PRO MIXER DJM-601 Professional 4-Channel DJ Mixer', 'DJM-601'],
    ['DIGIMORE … Feedback Manager for PA System (DFM-6XO)', 'DFM-6XO'],
    ['DIGIMORE … (Four Channel Cordless) (D-360)', 'D-360'],
    ['DIGIMORE … Live Sound (D-290), Black', 'D-290'],
    ['DIGIMORE … Podcasting Live Streaming Singing PC Mobile YouTube (D-410/400)', 'D-410/400'],
    ['DIGIMORE D-1210 Bluetooth Voice Amplifier … Colleges (Red)', 'D-1210'],
    ['DIGIMORE … (D-800 Pro Bodypack)', 'D-800 PRO BODYPACK']
  ])('%s → %s', (title, expected) => {
    expect(extractModelCode(title)).toBe(expected);
  });

  it('returns null when no model code exists', () => {
    expect(extractModelCode('DIGIMORE 80W Portable Bluetooth Speaker')).toBeNull();
    expect(extractModelCode(null)).toBeNull();
  });

  it('suggests a model for nearly every ASIN in the real export', () => {
    const csv = readFileSync(join(__dirname, '..', 'docs', 'Sales_ASIN_Manufacturing_Retail_India_Custom_1-1-2026_1-12-2026.csv'), 'utf8');
    const rows = parseRetailCsv(csv).rows;
    const unmapped = rows.filter(r => extractModelCode(r.title) === null).map(r => r.asin);
    // These titles genuinely carry no model code; they go to the admin's unmapped queue:
    // "DIGIMORE 80W Portable Bluetooth Speaker", 'DIGIMORE Wall Speakers (5.25" 80W, Black|White)'.
    expect(unmapped.sort()).toEqual(['B0FNDMK8LX', 'B0FNDPDNMS', 'B0G3VV1122']);
    const d460 = rows.filter(r => extractModelCode(r.title) === 'D-460 LITE');
    expect(d460.length).toBe(4);
  });
});
