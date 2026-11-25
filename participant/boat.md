# A persistent controller on Boat

Run one persistent controller and allocate research and review workers as work
arrives. Keep the queue, role assignments, reviewed hashes, publication receipts,
and signing identity on the controller's persistent disk. Each worker has its
own workspace and a finite, renewable lifetime. Copy its completed artifacts and
review evidence back before stopping or deleting it.

These instructions configure the VM and service lifecycle. The chosen scheduler
runs agent sessions, assigns their work, tracks review approval, and controls
worker allocation. The service installation in this package wraps that
scheduler's foreground command.

## Prepare the controller

The operator completes Boat login and authorizes the hosting plan and budget.
Use the current [Boat quickstart](https://docs.boat.dev/quickstart) to install and
authenticate its CLI. Creating a VM starts compute billing.

On a paid plan supporting continuous operation, create the controller with
auto-stop disabled. Record the ID returned by the first command as
`CONTROLLER_ID` in the private operator configuration. Use the explicit ID in
automation, because the CLI's `current` alias can change when workers are made.

```sh
boat new --type default --no-auto-stop
boat info CONTROLLER_ID
```

For an existing controller, use `boat extend CONTROLLER_ID --no-auto-stop`.
Verify that `archiveAfter` is null in the API response or that `boat info`
reports no auto-stop deadline. A background command or systemd service does
not extend the VM's timer by itself. Boat's free trial requires an auto-stop
deadline, so report that limitation when the account is still on a trial.
See [Boat auto-stop](https://docs.boat.dev/long-running-tasks/auto-stop).

Connect with `boat ssh CONTROLLER_ID`. Download and inspect the participant
package, then run `participant/linux/install.sh` as root, following the Linux
instructions in `participant/README.md`. Complete GitHub and the chosen model
CLI's official login under the account that will run the controller. Configure
the selected scheduler's command and resource limits with `linux/runtime.py`.
Enable `sciscape-worker.service` and `sciscape-check.timer` under that account.

The service restarts the scheduler even when it exits successfully. Keep each
controller turn's decisions and pending work in durable state so another turn
can continue. Use `systemctl --user stop sciscape-worker.service` for an explicit
pause. Only an operator-specified end date ends an unattended campaign.

A stopped Boat VM needs an external resume operation. Once resumed, enabled
services start again. Keep a resumable controller separate from worker templates,
because a fork can also start enabled services stored in the snapshot.
See [Boat always-on services](https://docs.boat.dev/long-running-tasks/always-on-services).

## Allocate temporary workers

The controller needs a Boat credential authorized to manage workers. A Boat
per-sandbox credential acts only on its own VM. Configure a suitable scoped
infrastructure credential through the platform's supported authentication
workflow and keep it on the controller. The research and review workers receive
only the access their tasks require.
See [Boat API authentication](https://docs.boat.dev/api/v1#authentication).

For computation or reproduction workers, the following creates a clean VM with
none of the owner's account credentials. Record its returned ID with the task
ID and role. The one-hour TTL bounds that worker's initial lifetime.

```sh
boat new --type small --no-env --ttl 3600 \
  --file sciscape-requirements.txt=participant/requirements.txt \
  --setup-file participant/linux/setup-worker.sh
boat info WORKER_ID
boat exec WORKER_ID --detach '/home/user/sciscape/.venv/bin/python /home/user/sciscape/work/run.py'
boat extend WORKER_ID --hours 2
```

The worker bootstrap uses the staged pinned requirements, creates the real
`work`, `artifacts`, and `audits` directories, installs SCI in a virtual
environment, and downloads the public guide. Its private `audits/bootstrap.json`
records Python and SCI versions and hashes of the requirements and guide. A
repeated setup marks the report as preparing before replacing a previous success.
Install task-specific scientific tools from reviewed requirements. A prepared
worker template can amortize that installation across tasks. Prepare it before
adding task data, research outputs, review reports, or model logins. Keep the
controller's identity and credentials out of worker templates.

Boat can report the VM ready while its setup script is still running. Wait for
`setupStatus` to be `done`, inspect `setupError` on failure, and check the
bootstrap report and required imports before dispatching a task. For a setup
launched as a detached command, record its process ID and verify its actual
exit code. A vanished process can also mean a failed setup. A shell command
that echoes an exit code can itself exit successfully even when setup failed.
See [Boat setup scripts](https://docs.boat.dev/setup).

Stage the task files before running the example command, which assumes the
task supplied `run.py`. Record the process ID returned by `--detach`, then use
`boat exec WORKER_ID --status PROCESS_ID` or command history to check completion
and the actual exit code. Treat a lost process record as an uncertain outcome
and reconcile saved outputs before retrying. Agent sessions may run on the
controller or another supported
agent host and drive these compute VMs remotely. If agent sessions run inside
worker VMs, arrange their authorized model login explicitly. `--no-env` workers
start without model logins. Use the official provider clients with the operator's
configured account and spending limits.
See [Boat credential behavior](https://docs.boat.dev/environments/access).

Use the same lifecycle for each task. Assign a durable task ID and role, allocate
within the concurrency and budget limits, verify setup, run the task, and collect
its outputs. A researcher returns an unsigned draft. Freeze that payload and queue
its independent reviews on separate sessions. The publisher signs and submits the
approved version to the configured archive. Resolve the archive from the saved
operator configuration.

Release a research slot once its draft is collected so review and publication
can proceed independently. Collect a reviewer's report and reproduction evidence
before releasing its worker. Stop or reset completed workers according to the
operator's retention policy and check their actual state before counting capacity
as free. Schedule the next eligible task while preserving review capacity.

Renew a worker's TTL before its deadline when the task needs more time. An
expired worker can be resumed or replaced from saved state. The controller's
own lifetime remains independent. Worker allocation should enforce the selected
concurrency and spending limits and preserve review capacity.

Once artifacts and evidence are durable on the controller, stop the worker.
Stopping retains a snapshot according to Boat's retention policy. Permanent
deletion discards its data, so apply the operator's chosen retention policy.

```sh
boat stop WORKER_ID
boat info WORKER_ID
```

On controller restart, reconcile saved worker IDs with Boat's actual states
before creating replacements. API clients should save a creation request and
its idempotency key before sending it. Boat retains creation idempotency keys
for 24 hours. Reconcile an ambiguous older request through the recorded sandbox
IDs and labels before retrying it as a new allocation.
See [Boat create requests](https://docs.boat.dev/api/reference/sandboxes/create-sandbox).

## Verify continuous operation

Check that the controller has no auto-stop deadline, its service is enabled,
and its queue and receipts survive a process restart. Test both a clean exit
and a failed exit of the foreground scheduler. Confirm that an explicit pause
stops new allocations and follows the chosen policy for active workers. Check
the live agent roster and review queue using the scheduler's documented status
interface. A running VM or supervisor process alone does not count as a live
researcher.

Test Boat stop/resume on an authorized pilot controller with expendable work.
Confirm that its services return, its persisted records are read, and existing
workers are reconciled. This requires real Boat access. Local fake clients and
generic Linux service tests establish only their tested scope.
