CREATE TABLE `blocks` (
  `block_index` bigint(20) unsigned NOT NULL,
  `block_time` bigint(20) unsigned DEFAULT NULL,
  `block_hash_id` bigint(20) unsigned DEFAULT NULL,
  `previous_block_hash_id` bigint(20) unsigned DEFAULT NULL,
  PRIMARY KEY (`block_index`),
  KEY `block_hash_id` (`block_hash_id`),
  KEY `previous_block_hash_id` (`previous_block_hash_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3 COLLATE=utf8mb3_unicode_ci;
INSERT INTO `blocks` VALUES
(499999,1700499999,1000000999998,1000000999997);
CREATE TABLE `sync_state` (
  `state_key` varchar(128) NOT NULL,
  `state_value` text DEFAULT NULL,
  `updated_at` datetime DEFAULT current_timestamp(),
  PRIMARY KEY (`state_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3 COLLATE=utf8mb3_general_ci;
INSERT INTO `sync_state` VALUES
('a_note','has ),( and \' and \\ and\nnewline and a trailing semicolon;','2026-12-08 00:00:00'),
('halt_pending:decoder','{\"reason\":\"halt\",\"block_index\":499999}','2026-12-08 00:00:01'),
('last_block','499999','2026-12-08 00:00:02'),
('zz_tail','x',NULL);
