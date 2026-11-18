# Synthetic. Routes are built from the method name at run time.
class Client
  def method_missing(name, *args)
    call_api(name.to_s.tr("_", "/"), *args)
  end

  def respond_to_missing?(name, include_private = false)
    true
  end
end
