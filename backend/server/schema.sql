CREATE DATABASE IF NOT EXISTS dine_and_dash
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE dine_and_dash;

CREATE TABLE IF NOT EXISTS restaurants (
  id CHAR(36) PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  slug VARCHAR(140) NOT NULL UNIQUE,
  email VARCHAR(190) NOT NULL,
  phone VARCHAR(40) NULL,
  address VARCHAR(255) NULL,
  currency CHAR(3) NOT NULL DEFAULT 'RWF',
  settings JSON NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS platform_users (
  id CHAR(36) PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(190) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS users (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(190) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('restaurant_admin','staff') NOT NULL DEFAULT 'staff',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_users_email (email),
  UNIQUE KEY uq_users_restaurant_email (restaurant_id, email),
  CONSTRAINT fk_users_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS restaurant_tables (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  table_number VARCHAR(20) NOT NULL,
  qr_id CHAR(36) NOT NULL UNIQUE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_table_number (restaurant_id, table_number),
  UNIQUE KEY uq_restaurant_tables_restaurant_id (restaurant_id, id),
  KEY idx_tables_restaurant_active (restaurant_id, active),
  CONSTRAINT fk_tables_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS menu_categories (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  name VARCHAR(80) NOT NULL,
  description VARCHAR(255) NULL,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_category_name (restaurant_id, name),
  UNIQUE KEY uq_menu_categories_restaurant_id (restaurant_id, id),
  CONSTRAINT fk_categories_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS menu_items (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  category_id CHAR(36) NOT NULL,
  name VARCHAR(120) NOT NULL,
  description TEXT NULL,
  price DECIMAL(12,2) NOT NULL,
  image_url VARCHAR(500) NULL,
  availability ENUM('available','unavailable','sold_out') NOT NULL DEFAULT 'available',
  customization_options JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_menu_items_restaurant_id (restaurant_id, id),
  KEY idx_items_restaurant_category (restaurant_id, category_id),
  KEY idx_items_availability (restaurant_id, availability),
  CONSTRAINT chk_item_price CHECK (price >= 0),
  CONSTRAINT fk_items_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE,
  CONSTRAINT fk_items_restaurant_category FOREIGN KEY (restaurant_id, category_id)
    REFERENCES menu_categories(restaurant_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS customers (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_customers_restaurant_id (restaurant_id, id),
  KEY idx_customers_restaurant_created (restaurant_id, created_at),
  CONSTRAINT fk_customers_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS dining_sessions (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  customer_id CHAR(36) NOT NULL,
  table_id CHAR(36) NOT NULL,
  session_identifier CHAR(36) NOT NULL UNIQUE,
  status ENUM('open','completed') NOT NULL DEFAULT 'open',
  started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_at TIMESTAMP NULL,
  UNIQUE KEY uq_dining_sessions_restaurant_id (restaurant_id, id),
  KEY idx_sessions_table_status (table_id, status),
  KEY idx_sessions_restaurant_started (restaurant_id, started_at),
  KEY idx_sessions_restaurant_customer (restaurant_id, customer_id),
  CONSTRAINT fk_sessions_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE,
  CONSTRAINT fk_sessions_restaurant_customer FOREIGN KEY (restaurant_id, customer_id)
    REFERENCES customers(restaurant_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_sessions_table FOREIGN KEY (table_id) REFERENCES restaurant_tables(id) ON DELETE RESTRICT,
  CONSTRAINT fk_sessions_restaurant_table FOREIGN KEY (restaurant_id, table_id)
    REFERENCES restaurant_tables(restaurant_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS orders (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  table_id CHAR(36) NOT NULL,
  dining_session_id CHAR(36) NOT NULL,
  order_number VARCHAR(24) NOT NULL UNIQUE,
  idempotency_key CHAR(36) NOT NULL,
  status ENUM('pending','confirmed','preparing','ready','served','cancelled') NOT NULL DEFAULT 'pending',
  payment_status ENUM('unpaid','paid') NOT NULL DEFAULT 'unpaid',
  subtotal DECIMAL(12,2) NOT NULL,
  tax_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
  service_charge DECIMAL(12,2) NOT NULL DEFAULT 0,
  total DECIMAL(12,2) NOT NULL,
  deleted_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_order_idempotency (dining_session_id, idempotency_key),
  UNIQUE KEY uq_orders_restaurant_id (restaurant_id, id),
  KEY idx_orders_restaurant_created (restaurant_id, created_at),
  KEY idx_orders_restaurant_status_time (restaurant_id, status, created_at),
  KEY idx_orders_restaurant_deleted_time (restaurant_id, deleted_at, created_at),
  KEY idx_orders_table (restaurant_id, table_id, created_at),
  CONSTRAINT chk_order_totals CHECK (subtotal >= 0 AND tax_amount >= 0 AND service_charge >= 0 AND total >= 0),
  CONSTRAINT fk_orders_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE,
  CONSTRAINT fk_orders_table FOREIGN KEY (table_id) REFERENCES restaurant_tables(id) ON DELETE RESTRICT,
  CONSTRAINT fk_orders_session FOREIGN KEY (dining_session_id) REFERENCES dining_sessions(id) ON DELETE RESTRICT,
  CONSTRAINT fk_orders_restaurant_table FOREIGN KEY (restaurant_id, table_id)
    REFERENCES restaurant_tables(restaurant_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_orders_restaurant_session FOREIGN KEY (restaurant_id, dining_session_id)
    REFERENCES dining_sessions(restaurant_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS order_items (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  order_id CHAR(36) NOT NULL,
  menu_item_id CHAR(36) NULL,
  item_name VARCHAR(120) NOT NULL,
  quantity INT NOT NULL,
  unit_price DECIMAL(12,2) NOT NULL,
  customization VARCHAR(500) NULL,
  special_instructions VARCHAR(500) NULL,
  CONSTRAINT chk_order_item_values CHECK (quantity > 0 AND unit_price >= 0),
  KEY idx_order_items_order (restaurant_id, order_id),
  CONSTRAINT fk_order_items_restaurant_order FOREIGN KEY (restaurant_id, order_id)
    REFERENCES orders(restaurant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_order_items_restaurant_menu FOREIGN KEY (restaurant_id, menu_item_id)
    REFERENCES menu_items(restaurant_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS order_status_history (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  order_id CHAR(36) NOT NULL,
  changed_by CHAR(36) NULL,
  old_status VARCHAR(20) NULL,
  new_status VARCHAR(20) NOT NULL,
  changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_order_history_order (restaurant_id, order_id, changed_at),
  CONSTRAINT fk_order_history_restaurant_order FOREIGN KEY (restaurant_id, order_id)
    REFERENCES orders(restaurant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_order_history_user FOREIGN KEY (changed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS bill_requests (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  dining_session_id CHAR(36) NOT NULL UNIQUE,
  status ENUM('requested','issued','paid','unpaid') NOT NULL DEFAULT 'requested',
  subtotal DECIMAL(12,2) NOT NULL,
  tax_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
  service_charge DECIMAL(12,2) NOT NULL DEFAULT 0,
  tip_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
  total DECIMAL(12,2) NOT NULL,
  UNIQUE KEY uq_bills_restaurant_id (restaurant_id, id),
  requested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_bills_restaurant_status (restaurant_id, status, requested_at),
  KEY idx_bills_restaurant_requested (restaurant_id, requested_at),
  CONSTRAINT fk_bills_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE,
  CONSTRAINT fk_bills_session FOREIGN KEY (dining_session_id) REFERENCES dining_sessions(id) ON DELETE RESTRICT,
  CONSTRAINT fk_bills_restaurant_session FOREIGN KEY (restaurant_id, dining_session_id)
    REFERENCES dining_sessions(restaurant_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS payments (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  bill_request_id CHAR(36) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  payment_method VARCHAR(50) NOT NULL,
  transaction_reference VARCHAR(120) NULL,
  status ENUM('pending','verified','failed') NOT NULL DEFAULT 'pending',
  verified_by CHAR(36) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  verified_at TIMESTAMP NULL,
  KEY idx_payments_bill (restaurant_id, bill_request_id, status),
  CONSTRAINT fk_payments_restaurant_bill FOREIGN KEY (restaurant_id, bill_request_id)
    REFERENCES bill_requests(restaurant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_payments_user FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS service_requests (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  dining_session_id CHAR(36) NOT NULL,
  table_id CHAR(36) NOT NULL,
  request_type ENUM('water','cutlery','assistance','waiter','napkins','cleaning','other') NOT NULL,
  description VARCHAR(300) NULL,
  status ENUM('pending','handled') NOT NULL DEFAULT 'pending',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  handled_at TIMESTAMP NULL,
  KEY idx_service_restaurant_status (restaurant_id, status, created_at),
  KEY idx_service_restaurant_created (restaurant_id, created_at),
  CONSTRAINT fk_service_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE,
  CONSTRAINT fk_service_session FOREIGN KEY (dining_session_id) REFERENCES dining_sessions(id) ON DELETE RESTRICT,
  CONSTRAINT fk_service_table FOREIGN KEY (table_id) REFERENCES restaurant_tables(id) ON DELETE RESTRICT,
  CONSTRAINT fk_service_restaurant_session FOREIGN KEY (restaurant_id, dining_session_id)
    REFERENCES dining_sessions(restaurant_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_service_restaurant_table FOREIGN KEY (restaurant_id, table_id)
    REFERENCES restaurant_tables(restaurant_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS reviews (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  dining_session_id CHAR(36) NOT NULL UNIQUE,
  food_rating TINYINT UNSIGNED NOT NULL,
  service_rating TINYINT UNSIGNED NOT NULL,
  accuracy_rating TINYINT UNSIGNED NOT NULL,
  waiting_rating TINYINT UNSIGNED NOT NULL,
  overall_rating TINYINT UNSIGNED NOT NULL,
  comments TEXT NULL,
  customer_name VARCHAR(120) NULL,
  anonymous BOOLEAN NOT NULL DEFAULT TRUE,
  admin_response TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_reviews_restaurant_date (restaurant_id, created_at),
  KEY idx_reviews_rating (restaurant_id, overall_rating),
  CONSTRAINT chk_review_ratings CHECK (food_rating BETWEEN 1 AND 5 AND service_rating BETWEEN 1 AND 5 AND accuracy_rating BETWEEN 1 AND 5 AND waiting_rating BETWEEN 1 AND 5 AND overall_rating BETWEEN 1 AND 5),
  CONSTRAINT fk_reviews_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE,
  CONSTRAINT fk_reviews_session FOREIGN KEY (dining_session_id) REFERENCES dining_sessions(id) ON DELETE RESTRICT,
  CONSTRAINT fk_reviews_restaurant_session FOREIGN KEY (restaurant_id, dining_session_id)
    REFERENCES dining_sessions(restaurant_id, id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS audit_logs (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  user_id CHAR(36) NULL,
  action VARCHAR(80) NOT NULL,
  entity_type VARCHAR(50) NOT NULL,
  entity_id CHAR(36) NULL,
  details JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_audit_restaurant_date (restaurant_id, created_at),
  CONSTRAINT fk_audit_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE,
  CONSTRAINT fk_audit_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS retention_policies (
  restaurant_id CHAR(36) NOT NULL,
  category ENUM('orders','reports','reviews','billing','service_requests') NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  retention_days INT UNSIGNED NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (restaurant_id, category),
  CONSTRAINT chk_retention_policy_days CHECK (retention_days IS NULL OR retention_days BETWEEN 1 AND 36500),
  CONSTRAINT chk_retention_policy_enabled CHECK (enabled = FALSE OR retention_days IS NOT NULL),
  CONSTRAINT fk_retention_policy_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS retention_job_runs (
  id CHAR(36) PRIMARY KEY,
  status ENUM('running','success','failed') NOT NULL,
  categories_processed INT UNSIGNED NOT NULL DEFAULT 0,
  error_message VARCHAR(1000) NULL,
  started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMP NULL,
  KEY idx_retention_job_started (started_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS retention_history (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  category ENUM('orders','reports','reviews','billing','service_requests') NOT NULL,
  retention_days INT UNSIGNED NULL,
  status ENUM('success','failed','skipped') NOT NULL,
  records_deleted INT UNSIGNED NOT NULL DEFAULT 0,
  records_archived INT UNSIGNED NOT NULL DEFAULT 0,
  details VARCHAR(1000) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_retention_history_restaurant (restaurant_id, created_at),
  KEY idx_retention_history_category (category, created_at),
  CONSTRAINT fk_retention_history_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS billing_retention_archive (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  source_bill_id CHAR(36) NOT NULL UNIQUE,
  retention_days INT UNSIGNED NOT NULL,
  bill_snapshot JSON NOT NULL,
  payments_snapshot JSON NOT NULL,
  orders_snapshot JSON NOT NULL,
  archived_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_billing_archive_restaurant_date (restaurant_id, archived_at),
  CONSTRAINT fk_billing_archive_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS notifications (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  event_type ENUM('order','service_request','bill','reservation') NOT NULL,
  related_id CHAR(36) NOT NULL,
  payload JSON NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_notifications_restaurant_id (restaurant_id, id),
  UNIQUE KEY uq_notifications_event (restaurant_id, event_type, related_id),
  KEY idx_notifications_restaurant_created (restaurant_id, created_at),
  CONSTRAINT fk_notifications_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS notification_receipts (
  restaurant_id CHAR(36) NOT NULL,
  notification_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  read_at TIMESTAMP NULL,
  dismissed_at TIMESTAMP NULL,
  PRIMARY KEY (notification_id, user_id),
  KEY idx_notification_receipts_user (user_id, read_at, dismissed_at),
  KEY idx_notification_receipts_restaurant_user (restaurant_id, user_id),
  CONSTRAINT fk_notification_receipt_notification FOREIGN KEY (restaurant_id, notification_id)
    REFERENCES notifications(restaurant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_notification_receipt_user FOREIGN KEY (user_id)
    REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS reservations (
  id CHAR(36) PRIMARY KEY,
  restaurant_id CHAR(36) NOT NULL,
  table_id CHAR(36) NULL,
  reference VARCHAR(12) NOT NULL UNIQUE,
  customer_name VARCHAR(120) NOT NULL,
  customer_phone VARCHAR(40) NOT NULL,
  customer_email VARCHAR(190) NULL,
  party_size TINYINT UNSIGNED NOT NULL,
  reservation_date DATE NOT NULL,
  reservation_time TIME NOT NULL,
  notes VARCHAR(500) NULL,
  status ENUM('pending','confirmed','seated','cancelled','declined') NOT NULL DEFAULT 'pending',
  source ENUM('online','staff') NOT NULL DEFAULT 'online',
  created_by CHAR(36) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_reservations_slot (restaurant_id, reservation_date, reservation_time, status),
  KEY idx_reservations_phone (restaurant_id, customer_phone),
  KEY idx_reservations_status_date (restaurant_id, status, reservation_date),
  CONSTRAINT chk_reservation_party CHECK (party_size BETWEEN 1 AND 40),
  CONSTRAINT fk_reservations_restaurant FOREIGN KEY (restaurant_id) REFERENCES restaurants(id) ON DELETE CASCADE,
  CONSTRAINT fk_reservations_table FOREIGN KEY (table_id) REFERENCES restaurant_tables(id) ON DELETE SET NULL,
  CONSTRAINT fk_reservations_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;
