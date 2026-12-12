# Heavy runs

Builds, stands and suites share an admission queue in the operating system
user's home directory. Each computer manages its own queue, including the hub.
The wrapper never stores command lines or environment variables. A label and
session id identify the work to the person looking at `openchamber-heavy status`.

## Why the queue runs inside the caller

A job keeps its shell permissions, current directory and environment. There
is no command-execution server. SQLite serializes admission across processes,
including separate OpenChamber installations for the same user. Tickets are
ordered by insertion. A dead waiting or running process gives up its place
the next time anyone reads the queue.

A background `wait` exits on admission, so OpenCode's ordinary shell result
wakes the session. The reservation lasts two minutes and its ticket can be
claimed only once by the same session. `run` combines waiting and execution
when there is no agent to wake. POSIX execution keeps the admitted PID; on
Windows the slot transfers to the spawned process. A stand holds its slot for
the lifetime of its foreground command. A command that daemonizes must use
its foreground option.

The default takes one slot per 8 GiB and per three available CPU cores,
bounded to one through four slots. `openchamber-heavy limit N` sets one shared
limit on this computer; `limit auto` restores the hardware default. Lowering
the limit allows current work to finish. Memory pressure can delay even the
first queued job. Shell commands started outside the wrapper do not reserve
capacity.

## Work a running server starts

A ticket belongs to one process. An agent cannot claim one for a check that an
MCP server already running beside it starts during a tool call, because the
agent's shell never owns that check. A ticket the agent holds in another shell
does not follow the check either, and with one slot it blocks a server that
queues its own work until the call times out.

The server has to hold the ticket. On macOS and Linux it starts this holder
before each check, with a pipe it keeps open as the holder's input, and writes
one line to it:

```
openchamber-heavy run "go-test" -- cat
```

1. The holder echoes the line once it is admitted. The server starts the check
   only then, and starts the check's own timeout there too. If the holder exits
   first, the check does not run.
2. The server closes the pipe when the check has ended, whatever the outcome.
   `cat` exits and the slot is free.
3. If the server dies, the system closes the pipe and the slot is free. A
   server that died while waiting keeps its place in line, then gives it up as
   soon as its turn comes.
4. If the holder dies during the check, the server stops the check, because
   the slot may already belong to someone else.

The slot follows the server, so a check that outlives a crashed server runs on
without a slot. The server must stop its checks with it. A check started this
way also does not receive `OPENCHAMBER_HEAVY_RUN_TICKET`, so it must not queue
for a slot itself.

The server and the agents' shells need the same `HOME`, because the queue lives
there. The tool call lasts for the wait plus the check, so its MCP `execution`
timeout must cover both. `held-by-client.test.js` runs this protocol against
the real command.

## Where the command is

A global npm install puts `openchamber-heavy` on `PATH`. A server unpacked into
its own directory does not, so the agent guidance names the full path to
`heavy.cjs` when OpenCode runs beside this server: OpenChamber launched it, or
its bridge plugin proved that it reads this server's files. Otherwise the
guidance names the bare command.

## Checking that admission wakes an agent

On an isolated OpenCode stand, set the limit to one and start a labelled
holder. Give a real agent the queue instructions and one request to run a
command that leaves an observable result. Wait for the agent to name the
holder and for its session history to show an idle event while its request
is still queued. Only then stop the holder by PID. Without sending another
prompt, check for the completed background-shell notification, the agent's
claim, the running queue entry and the command's result.
