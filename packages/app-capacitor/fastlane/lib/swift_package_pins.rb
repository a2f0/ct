# frozen_string_literal: true

require 'open3'

# Holds an iOS release archive to the Swift package pins committed at HEAD.
# Xcode writes Package.resolved only for remote packages. Capacitor and its
# plugins build from node_modules, so normally there is no file; one that
# appears means a package came from the network, usually because the plugins
# were reinstalled without a sync. The archive also disables automatic
# resolution; this refuses a lockfile that differs from HEAD before or after
# the build, including one a previously rejected build left behind.
class SwiftPackagePins
  class MismatchError < StandardError; end

  def self.verify_around(path, &)
    new(path).verify_around(&)
  end

  def initialize(path)
    @path = path
    @committed = committed_contents
  end

  def verify_around
    verify!('before')
    result = yield
    verify!('after')
    result
  end

  private

  # nil when HEAD tracks no lockfile, whose directory then need not exist.
  def committed_contents
    directory = Pathname(@path).ascend.find(&:directory?)
    file = Pathname(@path).relative_path_from(directory).to_s
    return nil if git(directory, 'ls-tree', '--name-only', 'HEAD', '--', file).empty?

    git(directory, 'show', "HEAD:./#{file}")
  end

  def git(directory, *)
    stdout, status = Open3.capture2('git', '-C', directory.to_s, *, binmode: true)
    raise MismatchError, "Could not read #{@path} at HEAD" unless status.success?

    stdout
  end

  def verify!(phase)
    return if (File.binread(@path) if File.exist?(@path)) == @committed

    recovery = @committed ? 'Restore it' : 'Delete it, run `bun run mobile:sync`,'
    raise MismatchError,
          "#{@path} differs from HEAD #{phase} the release build; " \
          "refusing an archive built with uncommitted Swift package pins. #{recovery} and build again."
  end
end
