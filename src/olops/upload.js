const FormData = require('form-data');
module.exports = async function upload(client, server, project, folder, filename, data) {
    const body = new FormData();
    body.append('qqfile', data, filename);
    body.append('name', filename);
    const result = await client.post(server + '/project/' + project + '/upload?folder_id=' + folder,
        body, { headers: body.getHeaders(), timeout: 180000 });
    if (result.data?.success === false || result.data?.error) throw new Error('Upload rejected');
};
