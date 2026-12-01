import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v1/deep',
  headers: {'Content-Type': 'application/json'},
  data: {
    a: {
      b: {
        c: {
          d: 'deep'
        }
      }
    },
    list: [[1, 2], [3]]
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
