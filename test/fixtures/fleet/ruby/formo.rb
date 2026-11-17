require "net/http"

class Formo
  def initialize(api_key, conn = nil)
    @apiKey = api_key
    @conn = conn
  end

  def _executeHTTPRequest(endpoint, parameters = nil, type = "GET")
    url = URI.parse(["https://api.formo.test", endpoint].join("/"))
    Net::HTTP.get_response(url)
  end

  def _executeGetRequest(endpoint, parameters = [])
    return _executeHTTPRequest(endpoint, parameters, "GET")
  end

  def _executePostRequest(endpoint, parameters = [])
    return _executeHTTPRequest(endpoint, parameters, "POST")
  end

  def getUser
    return _executeGetRequest("user")
  end

  def getForms
    return _executeGetRequest("user/forms")
  end

  def getHistory
    _executeGetRequest "user/history"
  end

  def logoutUser
    return _executeGetRequest("user/logout")
  end

  def getForm(formID)
    return _executeGetRequest("form/" + formID)
  end

  def getFormQuestions(formID)
    return _executeGetRequest("form/#{formID}/questions")
  end

  def createFormWebhook(formID, webhookURL)
    return _executePostRequest("form/" + formID.to_s + "/webhooks", { "webhookURL" => webhookURL })
  end

  # Faraday style: bare verb on a connection, keyword body.
  def deleteForm(formID)
    @conn.delete("/form/#{formID}")
  end

  def renameForm(formID, title)
    @conn.put("/form/#{formID}/title", title: title)
  end
end
