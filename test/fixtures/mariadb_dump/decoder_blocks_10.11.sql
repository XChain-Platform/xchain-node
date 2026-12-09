/*M!999999\- enable the sandbox mode */ 
-- MariaDB dump 10.19  Distrib 10.11.19-MariaDB, for debian-linux-gnu (aarch64)
--
-- Host: localhost    Database: dec_probe
-- ------------------------------------------------------
-- Server version	10.11.19-MariaDB-ubu2204

/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;
/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;
/*!40101 SET NAMES utf8mb4 */;
/*!40103 SET @OLD_TIME_ZONE=@@TIME_ZONE */;
/*!40103 SET TIME_ZONE='+00:00' */;
/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;
/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;
/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;
/*!40111 SET @OLD_SQL_NOTES=@@SQL_NOTES, SQL_NOTES=0 */;

--
-- Table structure for table `blocks`
--

DROP TABLE IF EXISTS `blocks`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `blocks` (
  `block_index` bigint(20) unsigned NOT NULL,
  `block_time` bigint(20) unsigned DEFAULT NULL,
  `block_hash_id` bigint(20) unsigned DEFAULT NULL,
  `previous_block_hash_id` bigint(20) unsigned DEFAULT NULL,
  PRIMARY KEY (`block_index`),
  KEY `block_hash_id` (`block_hash_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3 COLLATE=utf8mb3_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `blocks`
--

LOCK TABLES `blocks` WRITE;
/*!40000 ALTER TABLE `blocks` DISABLE KEYS */;
INSERT INTO `blocks` VALUES
(0,1600000000,0,1),
(1,1600000001,2,3),
(2,1600000002,4,5),
(33394,1600033394,66788,66789),
(33395,1600033395,66790,66791),
(33396,1600033396,66792,66793);
INSERT INTO `blocks` VALUES
(33397,1600033397,66794,66795),
(33398,1600033398,66796,66797),
(33399,1600033399,66798,66799),
(65149,1600065149,130298,130299),
(65150,1600065150,130300,130301),
(65151,1600065151,130302,130303);
INSERT INTO `blocks` VALUES
(65152,1600065152,130304,130305),
(65153,1600065153,130306,130307),
(65154,1600065154,130308,130309),
(95928,1600095928,191856,191857),
(95929,1600095929,191858,191859),
(95930,1600095930,191860,191861);
INSERT INTO `blocks` VALUES
(95931,1600095931,191862,191863),
(95932,1600095932,191864,191865),
(95933,1600095933,191866,191867),
(119998,1600119998,239996,239997),
(119999,1600119999,239998,239999),
(120000,1600120000,240000,240001);
/*!40000 ALTER TABLE `blocks` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `sync_state`
--

DROP TABLE IF EXISTS `sync_state`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `sync_state` (
  `state_key` varchar(64) NOT NULL,
  `state_value` text DEFAULT NULL,
  PRIMARY KEY (`state_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `sync_state`
--

LOCK TABLES `sync_state` WRITE;
/*!40000 ALTER TABLE `sync_state` DISABLE KEYS */;
INSERT INTO `sync_state` VALUES
('note','has ),( and \' and \\ and\nnewline');
/*!40000 ALTER TABLE `sync_state` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Dumping routines for database 'dec_probe'
--
/*!40103 SET TIME_ZONE=@OLD_TIME_ZONE */;

/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;
/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;
/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;

-- Dump completed on 2026-12-09  1:20:40
