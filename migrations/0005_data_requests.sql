CREATE TABLE data_requests (
  id            CHAR(36)                                                   NOT NULL PRIMARY KEY,
  venue_id      CHAR(36)                                                   NOT NULL,
  user_id       CHAR(36)                                                   NOT NULL,
  kind          ENUM('access', 'erasure')                                  NOT NULL,
  status        ENUM('pending', 'waiting', 'processing', 'done', 'rejected') NOT NULL,
  customer_name VARCHAR(80)                                                NULL,
  requested_at  DATETIME(3)                                                NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  due_at        DATETIME(3)                                                NOT NULL,
  resolved_at   DATETIME(3)                                                NULL,
  resolved_by   CHAR(36)                                                   NULL,
  note          VARCHAR(300)                                               NULL,
  KEY idx_data_requests_venue (venue_id, requested_at),
  KEY idx_data_requests_user (venue_id, user_id, kind, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erasure_replies (
  request_id CHAR(36)    NOT NULL,
  service    VARCHAR(20) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (request_id, service),
  CONSTRAINT fk_erasure_replies_request FOREIGN KEY (request_id) REFERENCES data_requests (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE export_links (
  token_hash  BINARY(32)   NOT NULL PRIMARY KEY,
  request_id  CHAR(36)     NOT NULL,
  storage_key VARCHAR(120) NOT NULL,
  expires_at  DATETIME(3)  NOT NULL,
  used_at     DATETIME(3)  NULL,
  KEY idx_export_links_request (request_id),
  CONSTRAINT fk_export_links_request FOREIGN KEY (request_id) REFERENCES data_requests (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
