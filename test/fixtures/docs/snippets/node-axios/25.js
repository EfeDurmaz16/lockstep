import axios from 'axios';

const options = {
  method: 'PATCH',
  url: 'https://api.example.com/v1/documents/doc_1',
  headers: {Authorization: 'Bearer sk_test_123', 'If-Match': '"etag-1"', 'Content-Type': 'application/json'},
  data: {
    title: 'New'
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
