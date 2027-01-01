# Maintenance stop

For O'Brien, when he needs the factory's server for maintenance. Nothing new starts, running jobs finish, and then the server is free. The emergency stop ("Not-Aus") is different: it aborts running jobs and stays with the Captain.

## Steps

1. **Agree with Scotty.** Say what you plan, when, and for how long. Scotty checks what is running and answers. Record it as an issue in the `factory` repo. The stop only holds the factory. The maintenance work itself still needs the Captain's approval.
2. **Set the stop**, on the server:

   ```bash
   sudo factory-maintenance on "O'Brien" "Docker update"
   ```

3. **Wait until the server is free.** A running job may take up to the configured time limit, or longer if it waits for its checks.

   ```bash
   sudo factory-maintenance status
   ```

   | Exit code | Meaning |
   |---|---|
   | 0 | Server is free, start the maintenance |
   | 2 | Something is still running, or the factory has not checked yet (about a minute) |
   | 3 | No maintenance stop is set |

4. **Do the maintenance.** The stop survives a restart of the service and of the server.
5. **Lift the stop** and check that the factory works again:

   ```bash
   sudo factory-maintenance off
   ```

The console has the same switch under *Betrieb* ("Wartungsstopp", then "Wartung beenden"). The banner at the top shows who set it, why, what is still running and when the server is free. The console password opens all switches, so O'Brien uses the command.

## What happens during the stop

- No station, test suite, preview or evaluation by Data starts, neither on the server nor on a worker.
- Jobs on a worker count as running, because they end when the server is away for more than 10 minutes.
- Updates of the factory wait. `sudo factory-rollout` by hand still works and does not lift the stop.
- Already running previews do not hold up the maintenance. They are interrupted when the server restarts.
- Results are still evaluated, and accepted pull requests are still merged if automerge is on.
- The stop has no time limit. It holds until somebody lifts it.

Files in `/var/lib/software-factory`: `maintenance.json` is the switch, `maintenance-state.json` is the runner's answer. Setting and lifting it by command is logged: `journalctl -t factory-maintenance`.
