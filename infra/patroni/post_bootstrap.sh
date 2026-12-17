#!/bin/bash
psql -v ON_ERROR_STOP=1 "$1" <<SQL
CREATE ROLE openrole LOGIN PASSWORD 'openrole_dev' CREATEDB;
CREATE DATABASE openrole OWNER openrole;
SQL
