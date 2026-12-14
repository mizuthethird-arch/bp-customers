CREATE TABLE customer_preferences (
  venue_id          CHAR(36)                  NOT NULL,
  user_id           CHAR(36)                  NOT NULL,
  notify_ready      TINYINT(1)                NOT NULL DEFAULT 1,
  preferred_payment ENUM('at_pickup', 'card') NOT NULL DEFAULT 'at_pickup',
  language          ENUM('es', 'gl')          NOT NULL DEFAULT 'es',
  allergen_filter   JSON                      NOT NULL,
  updated_at        DATETIME(3)               NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (venue_id, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE consents (
  id             CHAR(36)                              NOT NULL PRIMARY KEY,
  venue_id       CHAR(36)                              NOT NULL,
  user_id        CHAR(36)                              NOT NULL,
  kind           ENUM('privacy', 'marketing', 'push')  NOT NULL,
  granted        TINYINT(1)                            NOT NULL,
  policy_version VARCHAR(20)                           NOT NULL,
  source         VARCHAR(10)                           NOT NULL,
  created_at     DATETIME(3)                           NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_consents_user (venue_id, user_id, kind, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
