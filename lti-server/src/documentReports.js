const { Pool } = require("pg");

function createDocumentReportStore({ host, port, database, user, pass }) {
  const pool = new Pool({ host, port, database, user, password: pass, max: 2 });
  let ready;
  function ensureTable() {
    ready ||= pool.query(`
      CREATE TABLE IF NOT EXISTS document_processor_reports (
        issuer text NOT NULL,
        client_id text NOT NULL,
        deployment_id text NOT NULL,
        asset_id text NOT NULL,
        timestamp timestamptz NOT NULL,
        result text NOT NULL,
        comment text NOT NULL,
        PRIMARY KEY (issuer, client_id, deployment_id, asset_id)
      )
    `).catch((error) => {
      ready = undefined;
      throw error;
    });
    return ready;
  }

  return {
    async save(identity, report) {
      await ensureTable();
      await pool.query(`
        INSERT INTO document_processor_reports
          (issuer, client_id, deployment_id, asset_id, timestamp, result, comment)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (issuer, client_id, deployment_id, asset_id)
        DO UPDATE SET timestamp = EXCLUDED.timestamp,
                      result = EXCLUDED.result, comment = EXCLUDED.comment
        WHERE EXCLUDED.timestamp > document_processor_reports.timestamp
      `, [...identity, report.timestamp, report.result, report.comment]);
    },
    async find(identity) {
      await ensureTable();
      const { rows } = await pool.query(`
        SELECT result, comment FROM document_processor_reports
        WHERE issuer = $1 AND client_id = $2 AND deployment_id = $3 AND asset_id = $4
      `, identity);
      return rows[0];
    },
  };
}

module.exports = { createDocumentReportStore };
