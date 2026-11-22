// Synthetic fixture (no third-party code): an openai-node-like client. Its transport is read; the list
// methods send through getAPIList, which the client class does not define (in openai-node it comes from the
// runtime the reader does not see), so their requests are unread sites, never a guessed verb.
class APIResource {
  constructor(client) {
    this._client = client;
  }
}

class Chat extends APIResource {
  create(body, options) {
    return this._client.post("/chat/completions", { body, ...options });
  }
}

class Files extends APIResource {
  create(body, options) {
    return this._client.post("/files", { body, ...options });
  }
  retrieve(fileId, options) {
    return this._client.get(`/files/${fileId}`, options);
  }
  del(fileId, options) {
    return this._client.delete(`/files/${fileId}`, options);
  }
  list(query, options) {
    return this._client.getAPIList("/files", Page, { query, ...options });
  }
}

class Models extends APIResource {
  retrieve(model, options) {
    return this._client.get(`/models/${model}`, options);
  }
  del(model, options) {
    return this._client.delete(`/models/${model}`, options);
  }
  list(options) {
    return this._client.getAPIList("/models", Page, options);
  }
}

class Batches extends APIResource {
  create(body, options) {
    return this._client.post("/batches", { body, ...options });
  }
  retrieve(batchId, options) {
    return this._client.get(`/batches/${batchId}`, options);
  }
  cancel(batchId, options) {
    return this._client.post(`/batches/${batchId}/cancel`, options);
  }
  list(query, options) {
    return this._client.getAPIList("/batches", Page, { query, ...options });
  }
}

class Embeddings extends APIResource {
  create(body, options) {
    return this._client.post("/embeddings", { body, ...options });
  }
}

class Moderations extends APIResource {
  create(body, options) {
    return this._client.post("/moderations", { body, ...options });
  }
}

class Images extends APIResource {
  generate(body, options) {
    return this._client.post("/images/generations", { body, ...options });
  }
}

class Speech extends APIResource {
  create(body, options) {
    return this._client.post("/audio/speech", { body, ...options });
  }
}

class Page {}

class OpenAILike {
  constructor(options) {
    this.options = options;
    this.chat = new Chat(this);
    this.files = new Files(this);
    this.models = new Models(this);
    this.batches = new Batches(this);
    this.embeddings = new Embeddings(this);
    this.moderations = new Moderations(this);
    this.images = new Images(this);
    this.speech = new Speech(this);
  }
  get(path, options) {
    return this.request("GET", path, options);
  }
  post(path, options) {
    return this.request("POST", path, options);
  }
  delete(path, options) {
    return this.request("DELETE", path, options);
  }
  request(method, path, options) {
    return fetch(`https://api.openai-like.test/v1${path}`, { method, ...options });
  }
}

module.exports = { OpenAILike };
