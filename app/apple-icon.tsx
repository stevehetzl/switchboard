import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';

export const size = { width: 180, height: 180 };
export const contentType = 'image/png';

// The home-screen icon: the mark of `icon.svg` on a full square, made at build time
export default async function AppleIcon() {
    const svg = await readFile(join(process.cwd(), 'app/icon.svg'), 'base64');
    return new ImageResponse(
        (
            // The mark's own dark grey behind it: iOS rounds the corners itself and shows transparent ones as black
            <div style={{ display: 'flex', width: '100%', height: '100%', background: '#26262a' }}>
                <img src={`data:image/svg+xml;base64,${svg}`} alt="" width={size.width} height={size.height} />
            </div>
        ),
        size,
    );
}
