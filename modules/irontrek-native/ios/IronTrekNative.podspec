Pod::Spec.new do |s|
  s.name           = 'IronTrekNative'
  s.version        = '1.0.0'
  s.summary        = 'Iron Trek platform services'
  s.description    = 'Workout timer notifications, tones and helpers for the Iron Trek app'
  s.license        = 'MIT'
  s.author         = 'Iron Trek'
  s.homepage       = 'https://github.com/montypythonii'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
