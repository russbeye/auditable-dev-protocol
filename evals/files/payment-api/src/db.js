const {Pool} = require("pg");

const pool = new Pool({connectionString: process.env.DATABASE_URL});

async function one(sql, params) {
  const {rows} = await pool.query(sql, params);
  return rows[0];
}

module.exports = {pool, one};
