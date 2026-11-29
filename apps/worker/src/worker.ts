// Worker process entrypoint. The job handlers live in the API package so they share the same
// domain services (state machine, notification outbox) and tests.
import '../../api/src/worker/main.ts';
