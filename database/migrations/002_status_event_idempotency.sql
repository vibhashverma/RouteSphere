-- A status event reference may be applied at most once per shipment (idempotent event processing).
CREATE UNIQUE INDEX shipment_history_event_ref_uq ON shipment_status_history(shipment_id, event_ref) WHERE event_ref IS NOT NULL;
CREATE INDEX audit_logs_created ON audit_logs(created_at DESC);
CREATE INDEX assignments_shipment ON assignments(shipment_id);
CREATE INDEX route_stops_shipment ON route_stops(shipment_id);
