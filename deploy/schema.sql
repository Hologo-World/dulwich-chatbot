-- Compass database (MySQL 8). The app also creates these automatically.

CREATE TABLE IF NOT EXISTS events (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    type VARCHAR(40) NOT NULL,
    at DATETIME(3) NOT NULL,
    sid VARCHAR(40),
    props JSON,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX events_at (at),
    INDEX events_type (type)
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS docs (
    k VARCHAR(80) PRIMARY KEY,
    v JSON NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS knowledge_chunks (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    source VARCHAR(400) NOT NULL,
    title VARCHAR(400),
    url VARCHAR(700),
    part INT,
    text MEDIUMTEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX chunks_source (source(191))
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS knowledge_images (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    url VARCHAR(700) NOT NULL,
    alt VARCHAR(700),
    page VARCHAR(700),
    page_title VARCHAR(400)
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS kb_files (
    name VARCHAR(200) PRIMARY KEY,
    content MEDIUMBLOB NOT NULL,
    uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS meta (
    k VARCHAR(60) PRIMARY KEY,
    v VARCHAR(200)
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;