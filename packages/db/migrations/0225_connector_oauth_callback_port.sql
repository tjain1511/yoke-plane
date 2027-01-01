-- For a connector that the harness connects to (ADR 0053): its program waits for the browser on this local
-- port, and the client was registered with it. Null: for the gateway, or any free one.
ALTER TABLE connector_oauth ADD COLUMN client_callback_port integer
  CHECK (client_callback_port BETWEEN 1024 AND 65535);
GRANT UPDATE (client_callback_port) ON connector_oauth TO yoke_app;
