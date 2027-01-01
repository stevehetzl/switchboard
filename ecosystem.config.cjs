// pm2's entry for the worker on the Mac mini (docs/setup.md, "The worker on the mini")
module.exports = {
    apps: [
        {
            name: 'switchboard-worker',
            script: 'scripts/worker.mjs',
            cwd: __dirname,
            node_args: '--env-file-if-exists=.env.local',
            autorestart: true,
            // A stop waits for the model call under way, so that its run can be given back. One that
            // takes longer is cut off, and its run is claimed again once its lease has ended.
            kill_timeout: 60_000,
            restart_delay: 5000,
        },
    ],
};
