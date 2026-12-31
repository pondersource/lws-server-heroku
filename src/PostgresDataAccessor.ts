import type { Readable } from 'node:stream';
import {
  addResourceMetadata, CONTENT_TYPE_TERM, DC, guardedStreamFrom, HttpError, isContainerIdentifier, LDP, NotFoundHttpError,
  parseContentType, parseQuads, POSIX, RDF, RepresentationMetadata, serializeQuads, SOLID_META,
  toLiteral, toNamedTerm, UnsupportedMediaTypeHttpError, updateModifiedDate, XSD, IANA,
} from '@solid/community-server';
import type { DataAccessor, Guarded, Representation, ResourceIdentifier } from '@solid/community-server';
import { getLoggerFor } from 'global-logger-factory';
import { Pool } from 'pg';

const N_QUADS = 'application/n-quads';

interface Row { path: string; metadata: string; modified: Date; size: number | null }

/**
 * Keeps documents, containers and their metadata in one Postgres table.
 * Every write is a single statement, so a document never exists with half its content or with old metadata.
 * The server keeps its accounts, sessions and signing keys in the same place, under `/.internal/`.
 */
export class PostgresDataAccessor implements DataAccessor {
  protected readonly logger = getLoggerFor(this);
  private readonly connectionVariable: string;
  private readonly maxDocumentSize: number;
  private pool?: Promise<Pool>;

  /**
   * @param connectionVariable - Name of the environment variable that has the address of the database.
   * @param maxDocumentSize - Largest document that is accepted, in bytes. Documents are kept in memory while saving.
   */
  public constructor(connectionVariable = 'DATABASE_URL', maxDocumentSize = 10485760) {
    this.connectionVariable = connectionVariable;
    this.maxDocumentSize = maxDocumentSize;
  }

  public async canHandle(representation: Representation): Promise<void> {
    if (!representation.binary) {
      throw new UnsupportedMediaTypeHttpError('Only binary data is supported.');
    }
  }

  public async getData(identifier: ResourceIdentifier): Promise<Guarded<Readable>> {
    const { rows } = await (await this.getPool()).query<{ data: Buffer }>(
      'SELECT data FROM resources WHERE path = $1 AND data IS NOT NULL',
      [ identifier.path ],
    );
    if (rows.length === 0) {
      throw new NotFoundHttpError();
    }
    return guardedStreamFrom(rows[0].data.length > 0 ? [ rows[0].data ] : []);
  }

  public async getMetadata(identifier: ResourceIdentifier): Promise<RepresentationMetadata> {
    const { rows } = await (await this.getPool()).query<Row>(
      'SELECT path, metadata, modified, length(data) AS size FROM resources WHERE path = $1',
      [ identifier.path ],
    );
    if (rows.length === 0) {
      throw new NotFoundHttpError();
    }
    return this.readMetadata(rows[0]);
  }

  public async* getChildren(identifier: ResourceIdentifier): AsyncIterableIterator<RepresentationMetadata> {
    const { rows } = await (await this.getPool()).query<Row>(
      'SELECT path, metadata, modified, length(data) AS size FROM resources WHERE parent = $1 ORDER BY path',
      [ identifier.path ],
    );
    for (const row of rows) {
      // Only what a listing shows, as the file backend of the server does
      const stored = await this.readMetadata(row);
      const child = new RepresentationMetadata({ path: row.path });
      addResourceMetadata(child, isContainerIdentifier({ path: row.path }));
      this.addDates(child, row);
      if (stored.contentType) {
        try {
          const { value } = parseContentType(stored.contentType);
          child.add(RDF.terms.type, toNamedTerm(`${IANA.namespace}${value}#Resource`));
        } catch {
          this.logger.warn(`Invalid content type "${stored.contentType}" for ${row.path}`);
        }
      }
      yield child;
    }
  }

  public async writeDocument(identifier: ResourceIdentifier, data: Guarded<Readable>, metadata: RepresentationMetadata):
  Promise<void> {
    // Read everything first: nothing is stored when the upload is cut off
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of data) {
      const buffer = Buffer.from(chunk as Buffer | string);
      size += buffer.length;
      if (size > this.maxDocumentSize) {
        throw new HttpError(413, 'PayloadTooLargeHttpError', `Documents can be at most ${this.maxDocumentSize} bytes.`);
      }
      chunks.push(buffer);
    }
    await this.write(identifier, metadata, Buffer.concat(chunks));
  }

  public async writeContainer(identifier: ResourceIdentifier, metadata: RepresentationMetadata): Promise<void> {
    await this.write(identifier, metadata, null);
  }

  public async writeMetadata(identifier: ResourceIdentifier, metadata: RepresentationMetadata): Promise<void> {
    const result = await (await this.getPool()).query(
      'UPDATE resources SET metadata = $2, modified = now() WHERE path = $1',
      [ identifier.path, await this.serialize(metadata) ],
    );
    if (result.rowCount === 0) {
      throw new NotFoundHttpError();
    }
  }

  public async deleteResource(identifier: ResourceIdentifier): Promise<void> {
    const result = await (await this.getPool()).query('DELETE FROM resources WHERE path = $1', [ identifier.path ]);
    if (result.rowCount === 0) {
      throw new NotFoundHttpError();
    }
  }

  private async write(identifier: ResourceIdentifier, metadata: RepresentationMetadata, data: Buffer | null):
  Promise<void> {
    const { path } = identifier;
    const parent = path.slice(0, path.replace(/\/$/u, '').lastIndexOf('/') + 1);
    await (await this.getPool()).query(
      `INSERT INTO resources (path, parent, metadata, data, modified) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (path) DO UPDATE SET metadata = $3, data = $4, modified = now()`,
      [ path, parent, await this.serialize(metadata), data ],
    );
  }

  /** The metadata as text, without what can be derived from the row. */
  private async serialize(metadata: RepresentationMetadata): Promise<string> {
    const copy = new RepresentationMetadata(metadata);
    for (const type of [ LDP.terms.Resource, LDP.terms.Container, LDP.terms.BasicContainer ]) {
      copy.remove(RDF.terms.type, type);
    }
    copy.removeAll(DC.terms.modified);
    if (isContainerIdentifier({ path: copy.identifier.value })) {
      copy.removeAll(CONTENT_TYPE_TERM);
    }
    const parts: string[] = [];
    for await (const part of serializeQuads(copy.quads(), N_QUADS)) {
      parts.push(String(part));
    }
    return parts.join('');
  }

  private async readMetadata(row: Row): Promise<RepresentationMetadata> {
    const metadata = new RepresentationMetadata({ path: row.path });
    if (row.metadata) {
      metadata.addQuads(await parseQuads(guardedStreamFrom(row.metadata), { format: N_QUADS }));
    }
    addResourceMetadata(metadata, isContainerIdentifier({ path: row.path }));
    this.addDates(metadata, row);
    return metadata;
  }

  private addDates(metadata: RepresentationMetadata, row: Row): void {
    updateModifiedDate(metadata, row.modified);
    const seconds = Math.floor(row.modified.getTime() / 1000);
    metadata.add(POSIX.terms.mtime, toLiteral(seconds, XSD.terms.integer), SOLID_META.terms.ResponseMetadata);
    if (row.size !== null) {
      metadata.add(POSIX.terms.size, toLiteral(row.size, XSD.terms.integer), SOLID_META.terms.ResponseMetadata);
    }
  }

  private async getPool(): Promise<Pool> {
    // A failed attempt is not kept, so the next request tries again
    this.pool ??= this.connect().catch((error: unknown): never => {
      this.pool = undefined;
      throw error;
    });
    return this.pool;
  }

  private async connect(): Promise<Pool> {
    const address = process.env[this.connectionVariable];
    if (!address) {
      throw new Error(`Set ${this.connectionVariable} to the address of a Postgres database.`);
    }
    const local = [ 'localhost', '127.0.0.1' ].includes(new URL(address).hostname);
    // Heroku Postgres requires TLS and uses certificates that no authority signed
    const pool = new Pool({ connectionString: address, max: 10, ssl: local ? false : { rejectUnauthorized: false }});
    // Without this listener, losing an idle connection stops the server
    pool.on('error', (error): void => {
      this.logger.error(`Lost a database connection: ${error.message}`);
    });
    try {
      await pool.query(`CREATE TABLE IF NOT EXISTS resources (
        path text PRIMARY KEY, parent text NOT NULL, metadata text NOT NULL, data bytea, modified timestamptz NOT NULL);
        CREATE INDEX IF NOT EXISTS resources_parent ON resources (parent)`);
    } catch (error: unknown) {
      await pool.end();
      throw error;
    }
    return pool;
  }
}
