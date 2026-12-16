Pod::Spec.new do |s|
  s.name           = 'Purchase'
  s.version        = '1.0.0'
  s.summary        = "Brigadier Unlimited, bought from the App Store"
  s.author         = 'Syncra SRL'
  s.homepage       = 'https://brigadier.sh'
  s.license        = 'UNLICENSED'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files   = '*.swift'
end
