import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import site from '@/site.json';
import './globals.css';
import Masthead from './masthead';

export const metadata: Metadata = {
    title: { default: site.title, template: `%s · ${site.title}` },
    description: site.description
};

export default function RootLayout({ children }: { children: ReactNode }) {
    return (
        <html lang="en">
            <body>
                <Masthead />
                {children}
                <footer>
                    <div className="wrap">
                        <p>
                            Built by <a href="https://stevehetzel.com">Steve Hetzel</a>. The shop, its customers and its
                            orders are made up.
                        </p>
                    </div>
                </footer>
            </body>
        </html>
    );
}
